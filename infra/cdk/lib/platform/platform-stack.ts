import { Aws, CfnOutput, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import {
  AllowedMethods,
  CachePolicy,
  CachedMethods,
  Distribution,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import { VpcOrigin } from 'aws-cdk-lib/aws-cloudfront-origins';
import {
  AccountRecovery,
  CfnManagedLoginBranding,
  FeaturePlan,
  ManagedLoginVersion,
  Mfa,
  OAuthScope,
  UserPool,
  UserPoolClient,
} from 'aws-cdk-lib/aws-cognito';
import {
  CfnSecurityGroupIngress,
  GatewayVpcEndpointAwsService,
  IpAddresses,
  ISubnet,
  PrefixList,
  SecurityGroup,
  SubnetType,
  Vpc,
} from 'aws-cdk-lib/aws-ec2';
import {
  ApplicationListener,
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ListenerAction,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { Construct } from 'constructs';
import { readStage, stackName } from '../shared/environment';
import { createParameter } from '../shared/ssm-parameters';

const CLOUD_FRONT_ORIGIN_PREFIX_LIST_NAME = 'com.amazonaws.global.cloudfront.origin-facing';

export interface PlatformStackProps extends StackProps {
  cloudFrontWebAclArn: string;
}

function managedLoginSettings(
  primaryColor: string,
  primaryHoverColor: string,
  pageColor: string,
  formBorderColor: string,
) {
  return {
    components: {
      form: {
        lightMode: {
          backgroundColor: 'ffffffff',
          borderColor: formBorderColor,
        },
      },
      pageBackground: {
        image: {
          enabled: false,
        },
        lightMode: {
          color: pageColor,
        },
      },
      primaryButton: {
        lightMode: {
          active: {
            backgroundColor: primaryHoverColor,
            textColor: 'ffffffff',
          },
          defaults: {
            backgroundColor: primaryColor,
            textColor: 'ffffffff',
          },
          disabled: {
            backgroundColor: 'ffffffff',
            borderColor: 'ffffffff',
          },
          hover: {
            backgroundColor: primaryHoverColor,
            textColor: 'ffffffff',
          },
        },
      },
    },
  };
}

// PlatformStack owns the shared network, entry point, and identity that db and web consume through SSM.
export class PlatformStack extends Stack {
  public readonly vpc: Vpc;
  public readonly albSecurityGroup: SecurityGroup;
  public readonly loadBalancer: ApplicationLoadBalancer;
  public readonly listener: ApplicationListener;
  public readonly distribution: Distribution;
  public readonly userPool: UserPool;
  public readonly platformUserPoolClient: UserPoolClient;
  public readonly tenantUserPoolClient: UserPoolClient;

  constructor(scope: Construct, id: string, props: PlatformStackProps) {
    const stage = readStage(scope);
    super(scope, id, {
      ...props,
      stackName: stackName(scope, 'platform'),
    });

    this.vpc = new Vpc(this, 'Vpc', {
      ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
      maxAzs: 2,
      natGateways: 1,
      vpcName: `workops-${stage}-vpc`,
      subnetConfiguration: [
        {
          name: 'public',
          subnetType: SubnetType.PUBLIC,
          cidrMask: 24,
        },
        {
          name: 'app',
          subnetType: SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
        {
          name: 'db',
          subnetType: SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
    });
    const appSubnets = this.vpc.selectSubnets({ subnetGroupName: 'app' }).subnets;
    const dbSubnets = this.vpc.selectSubnets({ subnetGroupName: 'db' }).subnets;

    // App private subnets reach S3 without sending that traffic through NAT.
    this.vpc.addGatewayEndpoint('S3GatewayEndpoint', {
      service: GatewayVpcEndpointAwsService.S3,
      subnets: [
        {
          subnets: appSubnets,
        },
      ],
    });

    // Only the ALB security group lives here; app, db, and migration groups belong to their repositories.
    this.albSecurityGroup = new SecurityGroup(this, 'AlbSecurityGroup', {
      vpc: this.vpc,
      securityGroupName: `workops-${stage}-alb-sg`,
      description: 'WorkOps ALB security group',
      allowAllOutbound: true,
    });

    this.loadBalancer = new ApplicationLoadBalancer(this, 'WebAlb', {
      vpc: this.vpc,
      internetFacing: false,
      loadBalancerName: `workops-${stage}-web-alb`,
      securityGroup: this.albSecurityGroup,
      vpcSubnets: {
        subnets: appSubnets,
      },
    });
    this.listener = this.loadBalancer.addListener('HttpListener', {
      port: 80,
      protocol: ApplicationProtocol.HTTP,
      open: false,
      defaultAction: ListenerAction.fixedResponse(404, {
        contentType: 'text/plain',
        messageBody: 'Not Found',
      }),
    });

    // CloudFront VPC Origin still needs ALB inbound permission; the AWS managed prefix list ID is looked up at synth.
    const cloudFrontOriginPrefixList = PrefixList.fromLookup(this, 'CloudFrontOriginFacing', {
      prefixListName: CLOUD_FRONT_ORIGIN_PREFIX_LIST_NAME,
      ownerId: 'AWS',
    });
    new CfnSecurityGroupIngress(this, 'AlbHttpIngressFromCloudFront', {
      groupId: this.albSecurityGroup.securityGroupId,
      ipProtocol: 'tcp',
      sourcePrefixListId: cloudFrontOriginPrefixList.prefixListId,
      fromPort: 80,
      toPort: 80,
      description: 'Allow CloudFront VPC origin to reach WorkOps ALB',
    });

    this.distribution = new Distribution(this, 'WebDistribution', {
      comment: `workops-${stage}-web-delivery`,
      defaultBehavior: {
        allowedMethods: AllowedMethods.ALLOW_ALL,
        cachedMethods: CachedMethods.CACHE_GET_HEAD,
        cachePolicy: CachePolicy.CACHING_DISABLED,
        origin: VpcOrigin.withApplicationLoadBalancer(this.loadBalancer, {
          protocolPolicy: OriginProtocolPolicy.HTTP_ONLY,
        }),
        originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      priceClass: PriceClass.PRICE_CLASS_200,
      webAclId: props.cloudFrontWebAclArn,
    });
    const cloudFrontHttpsUrl = `https://${this.distribution.distributionDomainName}`;

    this.userPool = new UserPool(this, 'UserPool', {
      userPoolName: `workops-${stage}-user-pool`,
      selfSignUpEnabled: false,
      // AdminCreateUser sends this WorkOps invitation while Cognito owns the temporary password flow.
      userInvitation: {
        emailSubject: 'WorkOps アカウント作成のお知らせ',
        emailBody: [
          '<p>WorkOps アカウントを作成しました。</p>',
          '<p>ユーザー名: <strong>{username}</strong></p>',
          '<p>一時パスワード: <strong>{####}</strong></p>',
          '<p>初回ログイン時に新しいパスワードを設定してください。</p>',
        ].join(''),
      },
      signInAliases: {
        username: true,
      },
      signInCaseSensitive: false,
      autoVerify: {
        email: true,
      },
      standardAttributes: {
        email: {
          required: true,
          mutable: true,
        },
      },
      mfa: Mfa.OFF,
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: false,
      },
      featurePlan: FeaturePlan.ESSENTIALS,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const userPoolDomain = this.userPool.addDomain('UserPoolDomain', {
      cognitoDomain: {
        domainPrefix: `workops-${stage}-${Aws.ACCOUNT_ID}`,
      },
      managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    });

    // Callback URLs follow Spring Security's default {baseUrl}/login/oauth2/code/{registrationId}.
    this.platformUserPoolClient = this.addAppClient(stage, 'Platform', 'platform', cloudFrontHttpsUrl);
    this.tenantUserPoolClient = this.addAppClient(stage, 'Tenant', 'tenant', cloudFrontHttpsUrl);

    // Managed Login branding differs by App Client so users can identify the active route inside Cognito.
    new CfnManagedLoginBranding(this, 'PlatformManagedLoginBranding', {
      userPoolId: this.userPool.userPoolId,
      clientId: this.platformUserPoolClient.userPoolClientId,
      returnMergedResources: false,
      settings: managedLoginSettings('5f1b1bff', '7f2525ff', 'fff7f7ff', 'd84a4aff'),
      useCognitoProvidedValues: false,
    });
    new CfnManagedLoginBranding(this, 'TenantManagedLoginBranding', {
      userPoolId: this.userPool.userPoolId,
      clientId: this.tenantUserPoolClient.userPoolClientId,
      returnMergedResources: false,
      settings: managedLoginSettings('0972d3ff', '033160ff', 'f6f9fcff', '7ba7d9ff'),
      useCognitoProvidedValues: false,
    });

    this.createNetworkContract(appSubnets, dbSubnets);
    createParameter(
      this,
      'WebIngressHttpListenerArnParameter',
      'web-ingress/listener/http-listener-arn',
      this.listener.listenerArn,
    );
    createParameter(this, 'UserPoolIdParameter', 'identity/user-pool-id', this.userPool.userPoolId);
    createParameter(
      this,
      'PlatformClientIdParameter',
      'identity/platform-client-id',
      this.platformUserPoolClient.userPoolClientId,
    );
    createParameter(
      this,
      'TenantClientIdParameter',
      'identity/tenant-client-id',
      this.tenantUserPoolClient.userPoolClientId,
    );
    createParameter(
      this,
      'HostedUiDomainBaseUrlParameter',
      'identity/hosted-ui-domain-base-url',
      userPoolDomain.baseUrl(),
    );
    createParameter(
      this,
      'CloudFrontHttpsUrlParameter',
      'web-delivery/cloudfront-https-url',
      cloudFrontHttpsUrl,
    );
    new CfnOutput(this, 'cloudFrontHttpsUrl', {
      value: cloudFrontHttpsUrl,
    });
  }

  private addAppClient(
    stage: string,
    idPrefix: string,
    registrationId: string,
    cloudFrontHttpsUrl: string,
  ): UserPoolClient {
    const callbackUrl = `${cloudFrontHttpsUrl}/login/oauth2/code/${registrationId}`;
    return this.userPool.addClient(`${idPrefix}Client`, {
      userPoolClientName: `workops-${stage}-${registrationId}-client`,
      generateSecret: false,
      oAuth: {
        flows: {
          authorizationCodeGrant: true,
        },
        scopes: [OAuthScope.OPENID, OAuthScope.EMAIL],
        callbackUrls: [callbackUrl],
        logoutUrls: [`${cloudFrontHttpsUrl}/login`],
        defaultRedirectUri: callbackUrl,
      },
    });
  }

  private createNetworkContract(appSubnets: ISubnet[], dbSubnets: ISubnet[]): void {
    createParameter(this, 'VpcIdParameter', 'foundation/vpc-id', this.vpc.vpcId);
    this.createSubnetContract('AppSubnetOne', 'app-1', this.requiredSubnet(appSubnets, 0, 'app subnet 1'));
    this.createSubnetContract('AppSubnetTwo', 'app-2', this.requiredSubnet(appSubnets, 1, 'app subnet 2'));
    this.createSubnetContract('DbSubnetOne', 'db-1', this.requiredSubnet(dbSubnets, 0, 'db subnet 1'));
    this.createSubnetContract('DbSubnetTwo', 'db-2', this.requiredSubnet(dbSubnets, 1, 'db subnet 2'));
    createParameter(
      this,
      'AlbSecurityGroupIdParameter',
      'foundation/security-groups/alb-sg-id',
      this.albSecurityGroup.securityGroupId,
    );
  }

  private createSubnetContract(idPrefix: string, contractName: string, subnet: ISubnet): void {
    createParameter(
      this,
      `${idPrefix}IdParameter`,
      `foundation/subnets/${contractName}/id`,
      subnet.subnetId,
    );
    createParameter(
      this,
      `${idPrefix}AvailabilityZoneParameter`,
      `foundation/subnets/${contractName}/availability-zone`,
      subnet.availabilityZone,
    );
  }

  private requiredSubnet(subnets: ISubnet[], index: number, description: string): ISubnet {
    if (subnets.length <= index) {
      throw new Error(`PlatformStack requires ${description}`);
    }
    return subnets[index];
  }
}
