# Roles

`roles.md` maps Cognito groups to a **closed set** of application permissions. It is not IAM and can never confer
AWS credentials.

Built-in roles: `ceo`, `cfo`, `cto`, `compliance`, `agent_owner`, `approver`, `administrator`.

Permissions: `agents.read`, `agents.write`, `agents.suspend`, `agents.retire`, `releases.submit`,
`releases.approve`, `releases.activate`, `permissions.read`, `permissions.apply`, `config.read`, `config.write`,
`config.activate`, `config.activate.policy`, `config.activate.budget`, `config.activate.models`, `approvals.read`, `approvals.decide`,
`runs.read`, `models.manage`, `benefits.write`, `benefits.validate`, `audit.read`, `dashboards.ceo`,
`dashboards.cfo`, `dashboards.cto`, `dashboards.compliance`, `users.admin`, `setup.admin`, `health.read`.

```yaml
roles:
  - id: agent_owner
    ownedAgentsOnly: true
    permissions: [agents.read, agents.write, releases.submit, runs.read, permissions.read, benefits.write]
groupBindings:
  - group: acp-agent-owners
    roles: [agent_owner]
    businessUnits: ['*']
```

- `businessUnits` limits a binding to listed units (`'*'` for all). `ownedAgentsOnly` limits a role to agents where
  the user is a named owner.
- Scopes are enforced on the server for every object; out-of-scope objects return 404.
- Roles are additive, but separation-of-duties checks always apply: release approvers must be independent of the
  submitter (and of the owners when `requireIndependentReleaseApprover` is set); approvals reject agent owners unless
  the tool allows it; benefits need an independent validator.
- Members of `acp-administrators` always keep minimum recovery permissions (`users.admin`, `setup.admin`,
  `config.read`, `config.write`, `config.activate`, `health.read`). The last administrator cannot be removed.
- Administrators do not approve outbound actions or validate benefits by default.
