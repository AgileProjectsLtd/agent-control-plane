// SPDX-License-Identifier: Apache-2.0
// The agents function: the only code that holds permission to look at, and switch, AI agents in the AWS account.
// It holds no permission to the installation's data and is never reached from the internet: the API function and
// the daily check invoke it by name with one of a few fixed requests (AgentsFunctionRequest). It never invokes an
// agent, a runtime or a model. Not deployed when installed with agentControl=off.
import { createAgentsFunctionHandler } from '@acp/aws-adapters';

export const handler = createAgentsFunctionHandler();
