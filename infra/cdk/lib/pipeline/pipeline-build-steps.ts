import { BuildEnvironment, ComputeType, LinuxArmBuildImage } from 'aws-cdk-lib/aws-codebuild';

export const GITLEAKS_IMAGE = 'ghcr.io/gitleaks/gitleaks:v8.30.1';

export function createBuildEnvironment(): BuildEnvironment {
  return {
    buildImage: LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_3_0,
    computeType: ComputeType.MEDIUM,
    // Docker runs Gitleaks before synth.
    privileged: true,
  };
}

// Gitleaks scans the checked-out files; CodePipeline source artifacts carry no git history.
export function gitleaksCommand(): string {
  return `docker run --rm -v "$CODEBUILD_SRC_DIR:/repo" ${GITLEAKS_IMAGE} dir /repo --redact --no-banner`;
}
