# Suspension

`POST /api/v1/agents/{id}/suspend` with a reason (3–500 characters) immediately blocks, after the state change is
committed:

- new runs, model calls and tool calls for the agent in every stage;
- pending and approved-but-not-dispatched approvals (they are cancelled).

**Limits:** suspension does not terminate external runtimes or in-flight work, and cannot reverse actions already
dispatched to external systems. The console states this when you suspend. Agents may still report completion of
runs that were already running.

Bulk suspension (`POST /api/v1/suspensions`) accepts exactly one selector: `businessUnitId`, `modelRef` or `toolId`.

`POST /api/v1/agents/{id}/resume` is explicit and revalidates: the active configuration must load and neither stage
role may have critical IAM drift. Retirement (`/retire`) is permanent; history and metrics are retained.

Optional identity-level suspension (IAM denies on the workload role) and runtime adapters (for example setting Lambda
reserved concurrency to zero) are not part of V1.
