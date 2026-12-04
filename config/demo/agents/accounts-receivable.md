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
modelRefs: [quill-pro]
budgetRef: accounts-receivable-budget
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
Run by the owning team. Agent Control Plane records it in the register and does not run it.
