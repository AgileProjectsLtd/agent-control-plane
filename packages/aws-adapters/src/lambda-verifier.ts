// SPDX-License-Identifier: Apache-2.0
import { GetFunctionCommand, LambdaClient } from '@aws-sdk/client-lambda';
import type { DeploymentVerifier, LambdaObservation } from '@acp/core';

export interface LambdaClientLike {
  send(command: object): Promise<Record<string, unknown>>;
}

/** Independently observes an externally deployed Lambda version (code hash, role). Read only. */
export class LambdaDeploymentVerifier implements DeploymentVerifier {
  readonly simulated = false;
  private readonly client: LambdaClientLike;
  constructor(client?: LambdaClientLike) {
    this.client = client ?? (new LambdaClient({}) as unknown as LambdaClientLike);
  }
  async observeLambda(functionArn: string, version: string): Promise<LambdaObservation | undefined> {
    try {
      const out = (await this.client.send(new GetFunctionCommand({ FunctionName: functionArn, Qualifier: version }))) as { Configuration?: Record<string, string | undefined> };
      const c = out.Configuration;
      if (!c?.CodeSha256 || !c.Role || !c.Version) return undefined;
      return { functionArn: c.FunctionArn?.replace(/:\d+$/, '') ?? functionArn, version: c.Version, codeSha256: c.CodeSha256, roleArn: c.Role, state: c.State, lastModified: c.LastModified };
    } catch (e) {
      if ((e as { name?: string }).name === 'ResourceNotFoundException') return undefined;
      throw e;
    }
  }
}
