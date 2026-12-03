import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { stagePath } from './environment';

export function createParameter(
  scope: Construct,
  id: string,
  suffix: string,
  stringValue: string,
): StringParameter {
  return new StringParameter(scope, id, {
    parameterName: stagePath(scope, suffix),
    stringValue,
  });
}
