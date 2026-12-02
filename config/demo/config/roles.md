---
kind: Roles
schemaVersion: 1
roles:
  - id: ceo
    permissions: [agents.read, dashboards.ceo]
  - id: cfo
    permissions: [agents.read, dashboards.cfo, benefits.validate, config.read, config.write, config.activate.budget]
  - id: cto
    permissions: [agents.read, agents.write, agents.suspend, agents.retire, releases.approve, releases.activate, permissions.read, runs.read, models.manage, config.read, config.write, config.activate.models, dashboards.cto, audit.read]
  - id: compliance
    permissions: [agents.read, agents.suspend, permissions.read, config.read, config.write, config.activate.policy, approvals.read, audit.read, dashboards.compliance]
  - id: agent_owner
    ownedAgentsOnly: true
    permissions: [agents.read, agents.write, releases.submit, runs.read, permissions.read, benefits.write]
  - id: approver
    permissions: [approvals.read, approvals.decide]
  - id: administrator
    permissions: [users.admin, setup.admin, config.read, config.write, config.activate, health.read, agents.read, audit.read, permissions.read, permissions.apply]
groupBindings:
  - group: acp-ceo
    roles: [ceo]
    businessUnits: ['*']
  - group: acp-cfo
    roles: [cfo]
    businessUnits: ['*']
  - group: acp-cto
    roles: [cto]
    businessUnits: ['*']
  - group: acp-compliance
    roles: [compliance, approver]
    businessUnits: ['*']
  - group: acp-agent-owners
    roles: [agent_owner]
    businessUnits: ['*']
  - group: acp-approvers
    roles: [approver]
    businessUnits: ['*']
  - group: acp-administrators
    roles: [administrator]
    businessUnits: ['*']
---
# Roles

Maps Cognito groups to a **closed set** of application permissions. This is not IAM: no role here can confer
AWS credentials. Roles are additive; separation-of-duties checks (independent release approver, no self-approval,
independent benefit validation) always apply on top.

The `acp-administrators` group always retains minimum recovery permissions (user administration, setup and
configuration) even if removed here. Administrators do not approve outbound actions or validate benefits by default.

Default responsibilities (shared by installed product and the interactive demo):

| Role | Can change |
|---|---|
| CEO | nothing by default (views estate, adoption and value; drills down) |
| CFO | budgets (`config.activate.budget`); validates or rejects benefit claims |
| CTO | suspends/resumes agents, maintains the model allowlist (`config.activate.models`), approves and activates releases |
| Compliance | activates policy revisions (`config.activate.policy`); decides exact pending tool requests (also bound to the `approver` role) |

Separation of duties still applies: nobody approves their own release, benefit or agent's action.
