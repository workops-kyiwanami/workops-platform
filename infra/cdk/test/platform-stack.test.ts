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

  test('creates a 3-tier VPC with one NAT gateway and an S3 gateway endpoint', () => {
    template.hasResourceProperties('AWS::EC2::VPC', { CidrBlock: '10.0.0.0/16' });
    template.resourceCountIs('AWS::EC2::NatGateway', 1);
    template.hasResourceProperties('AWS::EC2::VPCEndpoint', {
      ServiceName: Match.objectLike({ 'Fn::Join': Match.arrayWith([Match.arrayWith(['.s3'])]) }),
    });
  });

  test('lets only CloudFront reach the internal ALB, which answers 404 by default', () => {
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

  test('registers the CloudFront callback URLs on the two Cognito app clients', () => {
    for (const registrationId of ['platform', 'tenant']) {
      template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
        ClientName: `workops-dev-${registrationId}-client`,
        GenerateSecret: false,
        CallbackURLs: [
          Match.objectLike({
            'Fn::Join': Match.arrayWith([Match.arrayWith([`/login/oauth2/code/${registrationId}`])]),
          }),
        ],
      });
    }
  });

  test('publishes exactly the contracts that workops-db and workops-web read', () => {
    const parameterNames = [
      'foundation/vpc-id',
      ...['app-1', 'app-2', 'db-1', 'db-2'].flatMap((subnet) => [
        `foundation/subnets/${subnet}/id`,
        `foundation/subnets/${subnet}/availability-zone`,
      ]),
      'foundation/security-groups/alb-sg-id',
      'web-ingress/listener/http-listener-arn',
      'identity/user-pool-id',
      'identity/platform-client-id',
      'identity/tenant-client-id',
      'identity/hosted-ui-domain-base-url',
      'web-delivery/cloudfront-https-url',
    ];
    template.resourceCountIs('AWS::SSM::Parameter', parameterNames.length);
    for (const name of parameterNames) {
      template.hasResourceProperties('AWS::SSM::Parameter', { Name: `/workops/dev/${name}` });
    }
  });
});
