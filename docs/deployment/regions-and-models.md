# Regions and models

## Regions

ACP V1 is single-region with no automatic regional failover. `us-east-1` is the suggested first region for testing;
it is not a data-residency recommendation. Before choosing a region, verify that the Amazon Bedrock models you want
are available there for your account.

## Models

Models are configured in `models.md` (see [models](../configuration/models.md)). A model can be used for inference
only when **all** of the following are true:

- it is `enabled` in the active model catalogue;
- `deployment.md` has `inferenceMode: live` (the synthetic `demo-model` works only in `demo` mode);
- an administrator has confirmed budget amounts (`confirmedByAdministrator: true` in `budgets.md`);
- input and output prices are configured (unknown price blocks budget-controlled inference);
- the model has passed **preflight** for exactly the configured model ID and inference profile.

Preflight runs from the console (Models & Tools) and uses Bedrock metadata APIs only; the control plane never holds
inference permissions.

There is **no automatic fallback** to another model and **no cross-region inference by default**. The baseline policy
denies cross-region inference; enabling it requires an explicit inference profile, disclosed destination regions and
an approved policy change.

ACP never subscribes to paid models or accepts model licence terms for you. If a model needs Marketplace or
provider-specific steps, complete them yourself; runtime roles are never granted Marketplace permissions.
