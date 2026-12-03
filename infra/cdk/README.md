# workops-platform CDK

WorkOps の VPC、internal ALB、CloudFront、WAF、Cognito と、それらを deploy する Pipeline を管理する CDK app です。

- `npm run build`、`npm run test`、`npm run lint`：Pipeline の Synth と同じ品質チェック
- `npx cdk synth`：環境変数 `WORKOPS_SOURCE_BRANCH`、`GITHUB_REPOSITORY`、`WORKOPS_OPS_NOTIFICATION_EMAIL`、`WORKOPS_CODECONNECTION_ARN` が必要
