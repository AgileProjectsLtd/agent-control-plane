---
kind: Organisation
schemaVersion: 1
id: default
name: My Organisation
currency: USD
timezone: UTC
businessUnits:
  - id: operations
    name: Operations
  - id: finance
    name: Finance
  - id: technology
    name: Technology
requireIndependentReleaseApprover: true
requireIndependentConfigApprover: false
requireIndependentBenefitValidator: true
---
# Organisation

Configure the organisation name, reporting timezone and business units here.

- `timezone` is used for **reporting** periods only. Budget enforcement always uses UTC calendar months.
- `requireIndependentReleaseApprover: true` means the person approving a production release cannot be the
  person who submitted it or one of the agent's named owners.
- `requireIndependentBenefitValidator: true` means Finance validation must be performed by someone other than
  the person who entered the benefit.
