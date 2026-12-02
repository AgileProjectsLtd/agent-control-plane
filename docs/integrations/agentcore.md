# Amazon Bedrock AgentCore

AgentCore Runtime, Gateway, Identity, Memory and Observability are **not** dependencies of ACP and ACP does not
install them. If you already use AgentCore to host an agent, you can integrate it as an external workload:

- Register the agent with `runtime.service: agentcore` and `accessProfile: registered` or `iam-managed` depending on
  whether you can give it a dedicated, ACP-verified execution role.
- Call the ACP agent API with SigV4 from the agent code (the SDK works in any Node.js runtime) for controlled model
  and tool requests.
- Note that the default ACP workload boundary denies `bedrock-agentcore:*` and `bedrock:*` for ACP-managed roles; an
  AgentCore-hosted agent's own runtime permissions must be reviewed separately and coverage will be reported as
  `integrated`, not `managed`, until verified.

> Status: integration recipe only. Not yet verified on AWS. See `examples/agentcore-integration`.
