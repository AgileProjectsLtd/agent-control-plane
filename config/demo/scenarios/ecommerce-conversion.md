---
kind: ScenarioProfile
schemaVersion: 1
id: ecommerce-conversion
agentId: ecommerce-conversion
description: "Synthetic behaviour profile for the fictional E-commerce Conversion Agent."
seed: 1292
stage: production
cadence:
  runsPerHour: 12
model:
  primary: meridian-8b
  fallback: null
  allowFallback: false
modelCallsPerRun: [1, 1]
tokens:
  input: [400, 1000]
  output: [100, 250]
operatingCostMicroUsdPerRun: 300
steps:
  - toolId: catalogue-read
    onDeny: fail
probabilities:
  technical: 99
  functional: 94
  business: 6
outcome:
  type: conversion
  benefitType: revenue_uplift
  unit: "order"
  valuePerSuccessMicroUsd: 85000000
  marginPercent: 12
  attribution: "Incremental order margin vs control group (fictional)"
humanReviewDelayMinutes: 0
dependencies: [catalogue-read]
history:
  days: 30
  runsPerDay: [250, 340]
---
# Scenario profile: E-commerce Conversion Agent (fictional)

Typed synthetic behaviour used by the external demo scenario driver. Every request it produces goes through the real
Agent Control Plane policy, approval and budget paths; denied actions are never recorded as successes.
