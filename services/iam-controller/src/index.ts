// SPDX-License-Identifier: Apache-2.0
// The only ACP function with IAM write permissions (scoped by IAM to the ACP workload role
// path). Invoked synchronously by control-plane functions with a desired-state request that
// is validated independently here. Never exposed through API Gateway.
import { AwsIamController, IamRequestRejected, type IamControllerRequest } from '@acp/aws-adapters';
import { LAMBDA_ENV } from '@acp/contracts';
import type { IamController } from '@acp/core';

export function createControllerHandler(build: (functionArn?: string) => IamController) {
  return async (event: IamControllerRequest, context?: { invokedFunctionArn?: string }) => {
    const controller = build(context?.invokedFunctionArn);
    try {
      if (event?.op === 'apply' && event.desired && typeof event.desired === 'object') {
        return { ok: true, observed: await controller.apply(event.desired) };
      }
      if (event?.op === 'observe' && typeof event.roleName === 'string' && /^[\w+=,.@-]{1,64}$/.test(event.roleName)) {
        return { ok: true, observed: await controller.observe(event.roleName, event.path) };
      }
      return { ok: false, error: 'invalid request' };
    } catch (e) {
      if (e instanceof IamRequestRejected) return { ok: false, error: e.message };
      throw e;
    }
  };
}

export const handler = createControllerHandler((arn) => {
  const m = /^arn:(aws[a-z-]*):lambda:[a-z0-9-]+:(\d{12}):function:/.exec(arn ?? '');
  const boundary = process.env[LAMBDA_ENV.boundaryPolicyArn];
  const installationName = process.env[LAMBDA_ENV.installationName];
  if (!m || !boundary || !installationName) throw new Error('iam-controller misconfigured');
  return new AwsIamController({ installationName, partition: m[1]!, accountId: m[2]!, boundaryPolicyArn: boundary });
});
