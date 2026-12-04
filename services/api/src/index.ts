// SPDX-License-Identifier: Apache-2.0
// The product API (/api/v1, Cognito JWT): one function for every route. Which workspace a request runs in is
// resolved from the membership records on every request; the sign-in service is read only for a person's
// verified email address.
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler((env, arn) => createAwsContext(env, { directory: true }, arn));
