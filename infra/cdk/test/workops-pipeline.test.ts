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
  const templateText = JSON.stringify(template.toJSON());

  test('reads the dev branch through the existing CodeConnection', () => {
    template.resourceCountIs('AWS::CodeStarConnections::Connection', 0);
    template.hasResourceProperties('AWS::CodePipeline::Pipeline', {
      Name: 'workops-dev-platform-pipeline',
      PipelineType: 'V2',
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

  test('deploys WebAclStack and PlatformStack in one stage without approval', () => {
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
    expect(templateText).not.toContain('ManualApproval');
  });

  test('runs Gitleaks before synth and drops CodeArtifact', () => {
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Source: Match.objectLike({
        BuildSpec: Match.stringLikeRegexp(
          'gitleaks:v8.30.1 dir /repo[\\s\\S]*npm run test[\\s\\S]*npm run lint[\\s\\S]*npx cdk synth',
        ),
      }),
    });
    expect(templateText).not.toContain('codeartifact');
    expect(templateText).not.toContain('format:check');
  });

  test('notifies pipeline failures by email', () => {
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Endpoint: testOpsNotificationEmail,
      Protocol: 'email',
    });
    template.hasResourceProperties('AWS::CodeStarNotifications::NotificationRule', {
      EventTypeIds: ['codepipeline-pipeline-pipeline-execution-failed'],
    });
  });
});
