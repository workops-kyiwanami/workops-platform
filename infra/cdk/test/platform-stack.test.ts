import { Match, Template } from 'aws-cdk-lib/assertions';
import { PlatformStack } from '../lib/platform/platform-stack';
import { createTestApp, testEnv, testWebAclArn } from './workops-test-fixtures';

describe('WorkOps PlatformStack', () => {
  const app = createTestApp('dev');
  const stack = new PlatformStack(app, 'PlatformStack', {
    env: testEnv,
    cloudFrontWebAclArn: testWebAclArn,
  });
  const template = Template.fromStack(stack);
  const templateText = JSON.stringify(template.toJSON());

  test('creates a 3-tier VPC with one NAT gateway and an S3 gateway endpoint', () => {
    template.hasResourceProperties('AWS::EC2::VPC', { CidrBlock: '10.0.0.0/16' });
    template.resourceCountIs('AWS::EC2::Subnet', 6);
    template.resourceCountIs('AWS::EC2::NatGateway', 1);
    template.resourceCountIs('AWS::EC2::VPCEndpoint', 1);
    template.hasResourceProperties('AWS::ECS::Cluster', { ClusterName: 'workops-dev-cluster' });
  });

  test('owns only the ALB security group and lets CloudFront reach the internal ALB', () => {
    template.resourceCountIs('AWS::EC2::SecurityGroup', 1);
    template.hasResourceProperties('AWS::EC2::SecurityGroup', {
      GroupName: 'workops-dev-alb-sg',
    });
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::LoadBalancer', {
      Name: 'workops-dev-web-alb',
      Scheme: 'internal',
    });
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 80,
      DefaultActions: [
        Match.objectLike({
          FixedResponseConfig: Match.objectLike({ StatusCode: '404' }),
        }),
      ],
    });
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      FromPort: 80,
      SourcePrefixListId: Match.anyValue(),
    });
  });

  test('serves the ALB through CloudFront with the WAF web ACL', () => {
    template.resourceCountIs('AWS::CloudFront::VpcOrigin', 1);
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ WebACLId: testWebAclArn }),
    });
  });

  test('registers CloudFront callback URLs on the Cognito app clients without an updater', () => {
    template.resourceCountIs('AWS::Cognito::UserPoolClient', 2);
    template.resourceCountIs('AWS::Cognito::ManagedLoginBranding', 2);
    expect(templateText).toContain('/login/oauth2/code/platform');
    expect(templateText).toContain('/login/oauth2/code/tenant');
    expect(templateText).not.toContain('placeholder.invalid');
    expect(templateText).not.toContain('CognitoClientUrlUpdater');
  });

  test('publishes the contracts that workops-db and workops-web read', () => {
    const parameterNames = [
      'foundation/vpc-id',
      'foundation/vpc-cidr-block',
      'foundation/availability-zones/az-1',
      'foundation/availability-zones/az-2',
      'foundation/subnets/app-1/id',
      'foundation/subnets/db-2/route-table-id',
      'foundation/security-groups/alb-sg-id',
      'foundation/ecs/cluster-name',
      'foundation/ecs/cluster-arn',
      'web-ingress/origin/alb-arn',
      'web-ingress/listener/http-listener-arn',
      'web-ingress/alb-full-name',
      'identity/user-pool-id',
      'identity/platform-client-id',
      'identity/tenant-client-id',
      'identity/hosted-ui-domain-base-url',
      'web-delivery/cloudfront-https-url',
    ];
    for (const name of parameterNames) {
      template.hasResourceProperties('AWS::SSM::Parameter', { Name: `/workops/dev/${name}` });
    }
  });
});
