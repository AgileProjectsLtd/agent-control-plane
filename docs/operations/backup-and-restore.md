# Backup and restore

> Status: backup and restore commands are V1 contracts; not yet verified on AWS. Point-in-time recovery is not a
> substitute for a tested restore.

```bash
pnpm ac backup --profile my-aws-profile --region us-east-1 --name agent-control-plane --out ./backup-2026-12-02
pnpm ac restore --profile my-aws-profile --region us-east-1 --name new-installation --from ./backup-2026-12-02
```

A backup includes:

- every item from the eight state tables (`acp-<name>-registry`, `-config`, `-runs`, `-approvals`, `-ledger`,
  `-audit`, `-aggregates`, `-outbox`);
- all configuration revision objects from the configuration bucket;
- an export of the active Markdown configuration and the manifest revision.

Backups may contain approval payloads and drafted content; store them encrypted with restricted access.

## Restoring to a new installation

1. Install a fresh ACP installation.
2. Restore into it while its tables are empty.
3. Re-bind identities: Cognito users are not part of the backup; invite users again. Workload role bindings
   reference IAM roles by account and name; reconcile each agent so ACP re-observes the roles (recreated roles
   have new unique IDs and must be re-verified).
4. Rotate any connector secrets.
5. Run `pnpm ac doctor`.
