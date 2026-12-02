import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import { BuildSpec } from 'aws-cdk-lib/aws-codebuild';
import { DetailType } from 'aws-cdk-lib/aws-codestarnotifications';
import {
  Artifact,
  PipelineNotificationEvents,
  PipelineType,
  Pipeline as CodePipelinePipeline,
} from 'aws-cdk-lib/aws-codepipeline';
import { CodeStarConnectionsSourceAction } from 'aws-cdk-lib/aws-codepipeline-actions';
import { CfnServiceLinkedRole, Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { CodeBuildStep, CodePipeline, CodePipelineFileSet } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import { stackName } from '../shared/environment';
import { createBuildEnvironment, gitleaksCommand } from './pipeline-build-steps';
import { PlatformStage } from './pipeline-deploy-stages';

export interface PipelineStackProps extends StackProps {
  stage: string;
  githubRepository: string;
  notificationEmail: string;
  codeConnectionArn: string;
}

interface GitHubRepositoryName {
  owner: string;
  repo: string;
}

export class PipelineStack extends Stack {
  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, {
      ...props,
      stackName: stackName(scope, 'platform-pipeline'),
    });

    const buildEnvironment = createBuildEnvironment();
    // The CodeStar Notifications service-linked role is account-wide; only this first pipeline creates it.
    const codeStarNotificationsRole = new CfnServiceLinkedRole(
      this,
      'CodeStarNotificationsServiceRole',
      {
        awsServiceName: 'codestar-notifications.amazonaws.com',
      },
    );
    const artifactBucket = new Bucket(this, 'ArtifactBucket', {
      bucketName: `workops-${props.stage}-platform-pipeline-artifacts`,
      encryption: BucketEncryption.S3_MANAGED,
      lifecycleRules: [
        {
          expiration: Duration.days(30),
          noncurrentVersionExpiration: Duration.days(1),
        },
      ],
      removalPolicy: RemovalPolicy.DESTROY,
      versioned: true,
    });
    const notificationTopic = new Topic(this, 'PipelineNotificationTopic', {
      topicName: `workops-${props.stage}-platform-pipeline-notifications`,
    });
    notificationTopic.addSubscription(new EmailSubscription(props.notificationEmail));

    const githubRepositoryName = this.parseGitHubRepository(props.githubRepository);
    const sourceArtifact = new Artifact('SourceArtifact');
    const sourceAction = new CodeStarConnectionsSourceAction({
      actionName: 'GitHubSource',
      branch: props.stage,
      connectionArn: props.codeConnectionArn,
      output: sourceArtifact,
      owner: githubRepositoryName.owner,
      repo: githubRepositoryName.repo,
      triggerOnPush: true,
    });

    const codePipeline = new CodePipelinePipeline(this, 'Pipeline', {
      artifactBucket,
      crossAccountKeys: false,
      pipelineName: `workops-${props.stage}-platform-pipeline`,
      pipelineType: PipelineType.V2,
      usePipelineRoleForActions: true,
    });
    codePipeline.addStage({
      actions: [sourceAction],
      stageName: 'Source',
    });

    const pipeline = new CodePipeline(this, 'CdkPipeline', {
      codeBuildDefaults: {
        buildEnvironment,
      },
      codePipeline,
      dockerEnabledForSynth: true,
      pipelineType: PipelineType.V2,
      selfMutation: true,
      synth: new CodeBuildStep('Synth', {
        buildEnvironment,
        commands: [
          gitleaksCommand(),
          'cd infra/cdk',
          'npm ci',
          'npm run build',
          'npm run test',
          'npm run lint',
          'npx cdk synth',
        ],
        env: {
          GITHUB_REPOSITORY: props.githubRepository,
          WORKOPS_CODECONNECTION_ARN: props.codeConnectionArn,
          WORKOPS_OPS_NOTIFICATION_EMAIL: props.notificationEmail,
          WORKOPS_SOURCE_BRANCH: props.stage,
        },
        input: CodePipelineFileSet.fromArtifact(sourceArtifact),
        partialBuildSpec: BuildSpec.fromObject({
          phases: {
            install: {
              'runtime-versions': {
                nodejs: 24,
              },
            },
          },
          version: '0.2',
        }),
        primaryOutputDirectory: 'infra/cdk/cdk.out',
        rolePolicyStatements: [
          new PolicyStatement({
            actions: ['ec2:DescribeAvailabilityZones'],
            effect: Effect.ALLOW,
            resources: ['*'],
          }),
          new PolicyStatement({
            actions: ['cloudformation:ListResources'],
            effect: Effect.ALLOW,
            resources: ['*'],
          }),
        ],
      }),
      usePipelineRoleForActions: true,
    });

    pipeline.addStage(new PlatformStage(this, 'DeployPlatform'));
    pipeline.buildPipeline();

    const pipelineNotifications = codePipeline.notifyOn(
      'PipelineNotifications',
      notificationTopic,
      {
        detailType: DetailType.BASIC,
        events: [PipelineNotificationEvents.PIPELINE_EXECUTION_FAILED],
      },
    );
    pipelineNotifications.node.addDependency(codeStarNotificationsRole);
  }

  private parseGitHubRepository(githubRepository: string): GitHubRepositoryName {
    const parts = githubRepository.split('/');
    const owner = parts[0];
    const repo = parts[1];

    if (parts.length !== 2 || !owner || !repo) {
      throw new Error('githubRepository must use owner/repo format');
    }

    return {
      owner,
      repo,
    };
  }
}
