import { Duration, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import { BuildSpec } from 'aws-cdk-lib/aws-codebuild';
import { DetailType } from 'aws-cdk-lib/aws-codestarnotifications';
import { PipelineNotificationEvents } from 'aws-cdk-lib/aws-codepipeline';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { EmailSubscription } from 'aws-cdk-lib/aws-sns-subscriptions';
import { CodeBuildStep, CodePipeline, CodePipelineSource } from 'aws-cdk-lib/pipelines';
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

export class PipelineStack extends Stack {
  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, {
      ...props,
      stackName: stackName(scope, 'platform-pipeline'),
    });

    const artifactBucket = new Bucket(this, 'ArtifactBucket', {
      autoDeleteObjects: true,
      encryption: BucketEncryption.S3_MANAGED,
      lifecycleRules: [{ expiration: Duration.days(30) }],
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const logGroup = new LogGroup(this, 'PipelineLogGroup', {
      removalPolicy: RemovalPolicy.DESTROY,
      retention: RetentionDays.ONE_WEEK,
    });
    const notificationTopic = new Topic(this, 'PipelineNotificationTopic', {
      topicName: `workops-${props.stage}-platform-pipeline-notifications`,
    });
    notificationTopic.addSubscription(new EmailSubscription(props.notificationEmail));

    const source = CodePipelineSource.connection(props.githubRepository, props.stage, {
      connectionArn: props.codeConnectionArn,
      triggerOnPush: true,
    });

    const pipeline = new CodePipeline(this, 'CdkPipeline', {
      artifactBucket,
      codeBuildDefaults: {
        buildEnvironment: createBuildEnvironment(),
        logging: { cloudWatch: { logGroup } },
      },
      pipelineName: `workops-${props.stage}-platform-pipeline`,
      selfMutation: true,
      synth: new CodeBuildStep('Synth', {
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
        input: source,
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
          // Vpc reads the account's AZs and PrefixList.fromLookup uses the CDK lookup role at synth.
          new PolicyStatement({
            actions: ['ec2:DescribeAvailabilityZones'],
            effect: Effect.ALLOW,
            resources: ['*'],
          }),
          new PolicyStatement({
            actions: ['sts:AssumeRole'],
            effect: Effect.ALLOW,
            resources: [`arn:${this.partition}:iam::${this.account}:role/cdk-*-lookup-role-*`],
          }),
        ],
      }),
    });

    pipeline.addStage(new PlatformStage(this, 'DeployPlatform'));
    pipeline.buildPipeline();

    pipeline.pipeline.notifyOn('PipelineNotifications', notificationTopic, {
      detailType: DetailType.BASIC,
      events: [PipelineNotificationEvents.PIPELINE_EXECUTION_FAILED],
      // Notification rule names are unique per account, so each repository names its own rule.
      notificationRuleName: `workops-${props.stage}-platform-pipeline-failed`,
    });
  }
}
