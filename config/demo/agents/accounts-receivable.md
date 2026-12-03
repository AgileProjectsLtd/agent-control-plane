---
kind: AgentCard
schemaVersion: 1
id: accounts-receivable
name: "Accounts Receivable Agent"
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
# Accounts Receivable Agent

## Purpose
Review overdue receivables and request approval to send polite payment reminders.

## Limitations
Sends payment reminders only. It never changes ledger entries or agrees payment terms.

## Notes
Runs in the owning team's own workload. Agent Control Plane governs its model and tool access and does not run its
code.
