---
kind: Budgets
schemaVersion: 1
organisationMonthlyLimitMicros: 100000000000
defaultUseCaseMonthlyLimitMicros: 8000000000
alertThresholdPercent: 80
useCases:
  - useCaseId: clinical-notes-scribe
    monthlyLimitMicros: 22000000000
  - useCaseId: imaging-worklist-priority
    monthlyLimitMicros: 14000000000
  - useCaseId: microsoft-365-copilot
    monthlyLimitMicros: 30000000000
  - useCaseId: patient-enquiry-assistant
    monthlyLimitMicros: 9000000000
---
Made-up monthly limits for the demo, in millionths of an Australian dollar: A$100,000 for the organisation and A$8,000
for a use case unless it has its own. The patient enquiry assistant is set to run over its limit so the Finance view
has something to show.
