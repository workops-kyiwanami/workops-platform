#!/usr/bin/env node
import { App, Environment, Tags } from 'aws-cdk-lib';
import { readRequiredEnv, setStage } from '../lib/shared/environment';
import { PipelineStack } from '../lib/pipeline/pipeline-stack';

const app = new App();
const stage = readRequiredEnv('WORKOPS_SOURCE_BRANCH');
setStage(app, stage);
const githubRepository = readRequiredEnv('GITHUB_REPOSITORY');
const notificationEmail = readRequiredEnv('WORKOPS_OPS_NOTIFICATION_EMAIL');
const codeConnectionArn = readRequiredEnv('WORKOPS_CODECONNECTION_ARN');
const env: Environment = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

// CDK app tags keep WorkOps resources traceable across top-level and Pipeline-managed stacks.
Tags.of(app).add('Project', 'WorkOps');
Tags.of(app).add('Environment', stage);
Tags.of(app).add('ManagedBy', 'CDK');

new PipelineStack(app, 'PipelineStack', {
  env,
  codeConnectionArn,
  githubRepository,
  notificationEmail,
  stage,
});
