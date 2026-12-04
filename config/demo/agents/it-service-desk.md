---
kind: AgentCard
schemaVersion: 1
id: it-service-desk
name: "IT Service Desk Agent"
businessUnitId: technology
businessOwnerUserId: chloe.marchetti
technicalOwnerUserId: ravi.kapoor
risk: medium
purpose: "Resolve routine IT requests from the knowledge base and update the service ticket."
modelRefs: [meridian-70b]
budgetRef: it-service-desk-budget
successMetric: request_resolved_without_escalation
benefitMethod: capacity_released
tags: [demo, fictional]
---
# IT Service Desk Agent

## Purpose
Resolve routine IT requests from the knowledge base and update the service ticket.

## Limitations
Handles routine requests from the knowledge base. It never changes access rights or resets credentials.

## Notes
Run by the owning team. Agent Control Plane records it in the register and does not run it.
