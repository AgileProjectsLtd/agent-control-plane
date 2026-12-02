# ADR 0006 — Policy layering and fail-safe matching

**Status:** Accepted

## Decision
- Platform invariants run first and cannot be edited: unregistered principal, invalid stage, tool not approved
  (disabled/ungranted/not available in stage), sandbox real side effect, model not approved.
- The **enterprise** layer defines the ceiling: an action must match an enterprise `allow` or `require_approval` rule,
  otherwise it is denied (`no_matching_rule`). Lower layers (business unit, agent, stage) may only add `deny` or
  `require_approval`; their `allow` rules are recorded but never relax a decision.
- Precedence: deny > require_approval > allow.
- Operators: shorthand equality, `equals`, `in`, `notIn`, `exists`. No regex, no expressions.
- Unknown and missing values are handled fail-safe: `in`/equality never match missing or `"unknown"` values; `notIn` and
  `exists: false` match them for restrictive (deny/require_approval) rules only. Therefore
  `modelOriginJurisdiction: {notIn: [US, GB]}` with `effect: deny` denies models of unknown origin.
- Exceptions are explicit enterprise rules with `expiresAt` and `exceptionReference`; expired rules are ignored. An
  exception `allow` can never override a `deny`.
- `require_approval` is supported for `tool.invoke` only in V1.
