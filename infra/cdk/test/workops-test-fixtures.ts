import { App } from 'aws-cdk-lib';
import { setStage } from '../lib/shared/environment';

export const testGitHubRepository = 'owner/repo';
export const testOpsNotificationEmail = 'ops@example.com';
export const testCodeConnectionArn =
  'arn:aws:codeconnections:ap-northeast-1:123456789012:connection/test-connection';
export const testWebAclArn =
  'arn:aws:wafv2:us-east-1:123456789012:global/webacl/test/00000000-0000-0000-0000-000000000000';
export const testEnv = {
  account: '123456789012',
  region: 'ap-northeast-1',
};

export function createTestApp(stage: string): App {
  const app = new App();
  setStage(app, stage);
  return app;
}
