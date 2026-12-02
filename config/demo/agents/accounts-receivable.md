---
kind: AgentCard
schemaVersion: 1
id: accounts-receivable
name: "Accounts Receivable Agent (fictional)"
businessUnitId: finance
businessOwnerUserId: hannah.kowal
technicalOwnerUserId: daniel.mensah
risk: medium
purpose: "Review overdue receivables and request approval to send polite payment reminders."
runtime:
  provider: aws
  service: lambda
  managedByACP: false
accessProfile: iam-managed
modelRefs: [quill-pro]
toolRefs: [ledger-read, report-draft, outbound-email]
budgetRef: accounts-receivable-budget
evaluationRef: finance-evaluation
successMetric: reminder_led_to_payment
benefitMethod: working_capital
tags: [demo, fictional]
---
# Accounts Receivable Agent (fictional)

## Purpose
Review overdue receivables and request approval to send polite payment reminders.

## Limitations
25300000

## Notes
Fictional agent used by the Agent Control Plane interactive demo. Its runs are produced by an external synthetic
scenario driver; Agent Control Plane does not run agent code.
