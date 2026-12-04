---
kind: AgentCard
schemaVersion: 1
id: customer-support-triage
name: "Customer Support Triage Agent"
businessUnitId: customer-service
businessOwnerUserId: sofia.lindqvist
technicalOwnerUserId: chloe.marchetti
risk: low
purpose: "Classify incoming support tickets, set priority and route them to the right queue."
modelRefs: [meridian-8b, tessera-mini]
budgetRef: customer-support-triage-budget
successMetric: ticket_routed_correctly
benefitMethod: capacity_released
tags: [demo, fictional]
---
# Customer Support Triage Agent

## Purpose
Classify incoming support tickets, set priority and route them to the right queue.

## Limitations
Sets priority and queue only. It never replies to customers or closes tickets.

## Notes
Run by the owning team. Agent Control Plane records it in the register and does not run it.
