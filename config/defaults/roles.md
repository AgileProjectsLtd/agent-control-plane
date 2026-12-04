---
kind: Roles
schemaVersion: 1
roles:
  - id: ceo
    permissions: [agents.read, dashboards.ceo]
  - id: cfo
    permissions: [agents.read, dashboards.cfo, benefits.validate, config.read, config.write, config.activate.budget]
  - id: cto
    permissions: [agents.read, agents.write, agents.activate, agents.suspend, agents.retire, config.read, config.write, config.activate.models, dashboards.cto, audit.read]
  - id: compliance
    permissions: [agents.read, agents.suspend, config.read, audit.read, dashboards.compliance]
  - id: agent_owner
    ownedAgentsOnly: true
    permissions: [agents.read, agents.write, agents.activate, benefits.write]
  - id: administrator
    permissions: [users.admin, setup.admin, config.read, config.write, config.activate, health.read, agents.read, audit.read]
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
    roles: [compliance]
    businessUnits: ['*']
  - group: acp-agent-owners
    roles: [agent_owner]
    businessUnits: ['*']
  - group: acp-administrators
    roles: [administrator]
    businessUnits: ['*']
---
# Roles

Maps sign-in groups to a **closed set** of application permissions. Roles are additive; separation-of-duties checks
(independent benefit validation, optional independent configuration approval) always apply on top.

The `acp-administrators` group always retains minimum recovery permissions (user administration, setup and
configuration) even if removed here. Administrators do not validate benefits by default.

Default responsibilities (shared by the product and the interactive demo):

| Role | Can change |
|---|---|
| CEO | nothing by default (views the register, adoption and value; drills down) |
| CFO | budgets (`config.activate.budget`); validates or rejects benefit claims |
| CTO | registers, activates, suspends, resumes and retires entries; maintains the model list (`config.activate.models`) |
| Compliance | suspends entries; reads the audit trail |
| Owner | registers and activates their own entries; enters benefit evidence |
