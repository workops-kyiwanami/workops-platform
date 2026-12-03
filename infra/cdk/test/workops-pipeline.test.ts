import { Match, Template } from 'aws-cdk-lib/assertions';
import { PipelineStack } from '../lib/pipeline/pipeline-stack';
import {
  createTestApp,
  testCodeConnectionArn,
  testEnv,
  testGitHubRepository,
  testOpsNotificationEmail,
} from './workops-test-fixtures';

describe('WorkOps platform pipeline', () => {
  const stage = 'dev';
  const app = createTestApp(stage);
  const pipelineStack = new PipelineStack(app, 'PipelineStack', {
    env: testEnv,
    codeConnectionArn: testCodeConnectionArn,
    githubRepository: testGitHubRepository,
    notificationEmail: testOpsNotificationEmail,
    stage,
  });
  const template = Template.fromStack(pipelineStack);

  test('reads the dev branch through the CodeConnection', () => {
    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Name: 'workops-dev-platform-pipeline',
      Stages: Match.arrayWith([
        Match.objectLike({
          Name: 'Source',
          Actions: [
            Match.objectLike({
              Configuration: Match.objectLike({
                BranchName: stage,
                ConnectionArn: testCodeConnectionArn,
                FullRepositoryId: testGitHubRepository,
              }),
            }),
          ],
        }),
      ]),
    });
  });

  test('deploys WebAclStack and PlatformStack in one stage', () => {
    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Stages: Match.arrayWith([
        Match.objectLike({
          Name: 'DeployPlatform',
          Actions: Match.arrayWith([
            Match.objectLike({ Name: Match.stringLikeRegexp('workops-dev-web-acl.Deploy') }),
            Match.objectLike({ Name: Match.stringLikeRegexp('workops-dev-platform.Deploy') }),
          ]),
        }),
      ]),
    });
  });

  test('runs Gitleaks in synth', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Source: Match.objectLike({
        BuildSpec: Match.stringLikeRegexp('gitleaks:v8.30.1 dir /repo'),
      }),
    });
  });

  test('keeps CodeBuild logs for seven days', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 7 });
  });

  test('notifies pipeline failures by email', () => {
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Endpoint: testOpsNotificationEmail,
      Protocol: 'email',
    });
    template.hasResourceProperties('AWS::CodeStarNotifications::NotificationRule', {
      Name: 'workops-dev-platform-pipeline-failed',
      EventTypeIds: ['codepipeline-pipeline-pipeline-execution-failed'],
    });
  });
});
