// SPDX-License-Identifier: Apache-2.0
// Dashboards, metric drill-down, benefits and audit (aggregates only; no arbitrary queries).
import { createAwsContext, createHttpHandler } from '@acp/aws-adapters';

export const handler = createHttpHandler('reporting-api', (env, arn) => createAwsContext(env, {}, arn));
