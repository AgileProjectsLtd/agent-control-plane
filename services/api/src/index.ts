// SPDX-License-Identifier: Apache-2.0
// The product API (/api/v1, Cognito JWT): one function for every route. Which workspace a request runs in is
// resolved from the membership records on every request; the sign-in service is read only for a person's
// verified email address. Where the installation has a connection to AWS agents, the API asks the agents function;
// it holds no permission over agents itself.
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler((env, arn) => createAwsContext(env, { directory: true, agents: true }, arn));
