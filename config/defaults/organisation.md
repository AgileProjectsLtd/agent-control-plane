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
requireIndependentConfigApprover: false
requireIndependentBenefitValidator: true
---
# Organisation

Configure the organisation name, reporting timezone and business units here.

- `timezone` is used for **reporting** periods only. Budget periods always use UTC calendar months.
- `requireIndependentBenefitValidator: true` means Finance validation must be performed by someone other than
  the person who entered the benefit.
