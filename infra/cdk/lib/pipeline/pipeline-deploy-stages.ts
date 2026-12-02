import { Stack, Stage } from 'aws-cdk-lib';
import { Construct } from 'constructs';
import { PlatformStack } from '../platform/platform-stack';
import { WebAclStack } from '../web/web-acl-stack';

export class PlatformStage extends Stage {
  public readonly webAclStack: WebAclStack;
  public readonly platformStack: PlatformStack;

  constructor(scope: Construct, id: string) {
    super(scope, id, {
      env: {
        account: Stack.of(scope).account,
        region: Stack.of(scope).region,
      },
    });

    // CloudFront WAF must live in us-east-1; its ARN reaches PlatformStack through a cross-region reference.
    this.webAclStack = new WebAclStack(this, 'WebAclStack', {
      crossRegionReferences: true,
      env: {
        account: Stack.of(scope).account,
        region: 'us-east-1',
      },
    });
    this.platformStack = new PlatformStack(this, 'PlatformStack', {
      cloudFrontWebAclArn: this.webAclStack.webAclArn,
      crossRegionReferences: true,
    });
    this.platformStack.addDependency(this.webAclStack);
  }
}
