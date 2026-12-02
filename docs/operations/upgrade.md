# Upgrade

> Status: the `pnpm ac upgrade` command is a V1 contract; not yet verified on AWS.

```bash
pnpm ac upgrade --profile my-aws-profile --region us-east-1 --name agent-control-plane --version X.Y.Z
```

The upgrade shows a change plan, exports active configuration and backs up state first, deploys, applies explicit
and idempotent schema migrations, and runs smoke tests. Seeding during upgrade only adds missing default documents;
your edits are never overwritten.

- A platform upgrade and an agent release are different operations; agent releases are unaffected.
- If a migration is irreversible, the release notes document the restore procedure and unattended downgrade is
  blocked.
- Consider a separate ACP installation (for example `uat`) to test platform upgrades.
- Check the compatibility matrix in the release notes for API, configuration schema and application versions.
