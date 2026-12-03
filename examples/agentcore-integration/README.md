# AgentCore integration recipe (unverified)

> **Status: recipe only — not tested against Amazon Bedrock AgentCore.** AgentCore Runtime, Gateway, Identity,
> Memory and Observability are **not** dependencies of Agent Control Plane.

Customers already hosting agents on AgentCore Runtime can bring them under ACP governance:

1. Register the agent in ACP with `runtime.service: agentcore` in its Agent Card.
2. Give the AgentCore runtime an execution role that ACP can verify: either let ACP create the workload role
   (Permissions → Apply) and configure AgentCore to use it, or adopt an existing role (`bindings` with
   `kind: workload`). The trust policy must name the AgentCore service principal for your region — ACP
   compiler generates Lambda trust only, so adoption is the expected path and drift findings on the trust policy
   are expected until an AgentCore trust template is added.
3. Route model and tool calls through the bridge (`src/acp-tools.ts`). Tool calls go through the ACP tool gateway.
   ACP never calls models: for each model call the bridge requests an ACP **permit** (policy, model grant and
   budget are checked), calls Amazon Bedrock itself (`ConverseCommand` with `modelId: permit.invokeModelId`,
   `requestMetadata: permit.requestMetadata`, `inferenceConfig.maxTokens: permit.maxOutputTokens`) and
   reports the usage. The runtime role holds `bedrock:InvokeModel` **only on the approved model ARNs**, as
   granted by ACP — do not add broader Bedrock permissions (ACP's drift check reports them). Unreported
   permits are charged in full after 15 minutes, and exceeding a permit's token limits trips the agent's
   model circuit breaker. Use a real approved Bedrock model alias here: the synthetic `demo-model` is not a
   Bedrock model.
4. Optional: export AgentCore observability traces and send scoped step events with `heartbeat`; ACP marks
   such data as self-reported.

Release governance (digest, evidence) is verified only for Lambda. For AgentCore runtimes the release
linkage is displayed as **unverified**.
