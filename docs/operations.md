# Operations

Day-to-day use of the register, and what there is to run. **Nothing in this version has been deployed to or verified
on AWS**, and there is no supported installation path yet (see [status](overview.md#status)).

## Switching an entry on and off

An entry is `draft`, `active`, `suspended` or `retired` (see [states](configuration.md#states)).

- **Activate** (`POST /api/v1/agents/{id}/activate`) marks a draft as in use. It needs a business owner on the card.
- **Suspend** (`POST /api/v1/agents/{id}/suspend`) takes a reason of 3 to 500 characters. **Resume** returns the entry
  to the state it had before.
- **Bulk suspend** (`POST /api/v1/suspensions`) takes exactly one of `businessUnitId` or `modelRef` and a reason, and
  suspends every matching entry the caller may suspend. The response lists which were suspended and which skipped.
- **Retire** (`POST /api/v1/agents/{id}/retire`) is permanent; history is kept.

Each of these is audited with the person and the reason. **None of them switches the underlying tool off.** ACP is not
connected to it, and the suspend response says so: someone must still switch the tool off with its provider or owner.
Treat a suspension as the instruction and the record, and confirm separately that it was carried out.

## Benefits

1. An owner enters a claim (`POST /api/v1/agents/{id}/benefits`): type, period, quantity, unit value, evidence,
   assumptions and a reference that identifies the claim, so the same benefit cannot be entered twice.
2. Finance sees the queue (`GET /api/v1/benefits`) and validates each claim
   (`POST /api/v1/benefits/{id}/validate`) with `approve`, `reject` or `request_correction`. With
   `requireIndependentBenefitValidator` (the default), the person who entered a claim cannot validate it.
3. A corrected claim replaces the returned one and keeps its reference; earlier versions and decisions are kept.
4. Finance can later mark a validated benefit as realised (`POST /api/v1/benefits/{id}/realise`).

Only validated benefits count towards ROI. Capacity released is counted in hours unless Finance converts it to money
when validating.

## Changing settings

Budgets, the model list, roles, organisation and dashboards are changed by uploading a new revision of the document,
validating it and activating it (see [revisions and activation](configuration.md#revisions-and-activation)). Rollback
is activating an earlier revision. Every activation is audited with before and after hashes.

## Users

There is no self-registration. An administrator invites a person by email (`POST /api/v1/users`) and sets their
groups (`PUT /api/v1/users/{userId}/groups`); the group decides the role. The last administrator cannot be removed.
A new installation walks the first administrator through four steps (`GET /api/v1/setup`): confirm the organisation,
review budgets, invite users and register a first entry.

## How current the figures are

Dashboard figures are recomputed from the records every five minutes (the schedule is fixed;
`aggregationIntervalMinutes` in the settings is recorded but not applied yet). "Updated" on a dashboard is the time of that computation, and the dashboard warns when
it is more than 15 minutes old. Aggregation failing never affects the register itself.

## Health

`GET /api/v1/health` (`health.read`, administrators by default) reports three checks: the active configuration
manifest exists, every active document verifies against its hash, and aggregation ran within the last 15 minutes.

## Deploying

The CDK app in `infra/cdk` defines three stacks (foundation, application, console). They synthesise
(`pnpm synth`) and are covered by assertion tests, but have not been deployed in this version, and the first
version's installer has been removed. If you deploy them yourself, the `ops` function takes these actions through
`lambda:InvokeFunction`, with no HTTP route:

| Action | What it does |
|---|---|
| `seed` | Uploads and activates any default document missing from the active configuration; never overwrites yours |
| `create-admin` | Invites the first administrator by email |
| `export-config`, `import-config` | What `pnpm ac export` and `pnpm ac import` call |
| `aggregate` | Recomputes dashboard rollups now |

State tables and the configuration bucket are retained when a stack is deleted. Point-in-time recovery is on for
every table except `aggregates`, which is recomputed. There is no backup, restore or upgrade command in this version.

`pnpm ac release` builds a release candidate (Lambda bundles, templates, SBOM and a manifest of hashes) from a clean
tree and never publishes; `pnpm ac verify-release` checks a candidate directory against its manifest.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| 503 `config_unavailable` | Active configuration missing or failed verification, or storage unreachable | Check `GET /api/v1/health`; run the `seed` action on a new installation |
| 409 on activating a setting | Someone else activated in between | Reload, review the change again and retry |
| 409 on activating an entry | It is not a draft, or has no business owner | Add a business owner to the card |
| 403 `self_approval_forbidden` | Validating a benefit, or activating a setting, that you entered yourself | Ask someone else with the role |
| 404 for something you know exists | It is outside your business units, or not an entry you own | Ask an administrator to check your groups |
| Dashboard shows "stale" | Aggregation has not run for 15 minutes | Check the aggregation schedule and its logs |
| Cost and activity are empty | No activity summaries have been recorded | Expected outside the demo: there is no way to enter them yet |
