# Uninstall

> Status: not yet verified on AWS.

```bash
pnpm ac uninstall --profile my-aws-profile --region us-east-1 --name agent-control-plane
```

By default uninstall **retains** state tables, the configuration and audit bucket and keys, and reports the retained
resources that continue to incur cost. A destructive purge requires an explicit flag and confirmation.

Uninstalling ACP does not remove your agent workloads or their IAM roles. ACP-owned workload roles
(`/acp/<name>/workloads/`) are listed so you can delete them deliberately; agents bound to them lose access to the
ACP gateway when ACP is removed. Remove the standalone example agent with its own stack (`cdk destroy`).
