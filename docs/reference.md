# Reference

What the register holds and how each part behaves. People use the console; the same operations are in the API under
`/api/v1`, described in [`packages/contracts/openapi.json`](../packages/contracts/openapi.json).

## The use-case card

One card per AI use case. Required: name, kind, provider, business unit, risk, purpose and the kinds of information
it handles (which may be none).

| Field | Meaning |
|---|---|
| `name` | What people call it. The id is made from the name and never changes |
| `type` | `assistant` (a licensed assistant), `embedded_feature` (AI inside an application), `agent` (acts on its own), `custom_solution` (built for you), `public_tool` (a public AI tool staff use) |
| `provider`, `product` | Who it comes from, and which product it is part of |
| `businessUnitId` | One of the business units in the organisation's settings |
| `ownerName`, `ownerEmail` | The accountable person. The email address is what makes someone the owner here |
| `technicalContact` | Who to ask about how it is set up |
| `risk` | `low`, `medium`, `high` or `critical`, as judged by the organisation |
| `purpose`, `usedBy`, `limitations` | What it is for, who uses it, and what it must not be used for |
| `dataCategories` | Any of `public`, `internal`, `confidential`, `financial`, `personal`, `health`, `children`. The register holds these labels, never the information |
| `benefitMethod` | How its value will be measured (a benefit type) |
| `recordUrl` | A link to its record somewhere else, such as a provider's admin console |
| `tags` | Free labels |

A card also has free-text notes, and can be exported as a file.

### Choosing the risk level

The form asks five yes-or-no questions and suggests a level. The person still chooses. Only the level is kept, not
the answers.

| # | Question |
|---|---|
| 1 | Does it help decide something about a person, such as their care, education, job or money? |
| 2 | If it got something wrong and nobody noticed, could a person be harmed or a law be broken? |
| 3 | Does it act or send anything by itself, before a person has checked it? |
| 4 | Does it handle information about people, such as customers, clients, staff or members of the public? |
| 5 | Do people outside the organisation see or rely on what it produces? |

| Suggested | When |
|---|---|
| Critical | Yes to 2 and 3 |
| High | Yes to 2; or yes to 1 and 3 |
| Medium | Any other yes |
| Low | No to all five |

### Importing a list from a spreadsheet

The IT lead can add up to 200 use cases at once (Use cases, then "Import from a spreadsheet"). The page gives a CSV
template and reads a CSV file or rows pasted from a spreadsheet. Excel workbook files (`.xlsx`) are not read: save as
CSV, or copy and paste.

Every row is checked before any is added, and the page shows what is wrong with each. Name, Kind of AI, Provider,
What it is for, Risk and In use already are required. A name already in the register stops that row, so loading the
same file twice adds nothing.

## Lifecycle

| State | Meaning | How it gets there |
|---|---|---|
| `idea` | Proposed | Registering without "already in use" |
| `assessed` | Someone has looked at what it is for, what it handles and its risk | `assess` |
| `approved` | Every required role has signed | The last sign-off on an approval request |
| `live` | In use | `go-live`; or registering with "already in use" |
| `paused` | Recorded as switched off, with a reason | `pause`; `resume` returns it to live |
| `retired` | No longer used; history kept | `retire` |

Every live use case of one business unit or one provider can be paused in one step. `review` records that an entry
is still accurate. None of these steps acts on the tool itself (see
[coverage](overview.md#coverage-declared-connected-enforced)).

Each entry also shows its approval status (`none`, `pending`, `approved`, `rejected` or `lapsed`), the rules it
breaks, and whether it is due for review. An approval lapses when the card is later changed to a higher risk, or to
handle information about people when it did not. An approved use case that is not yet live then goes back to
assessed; one in use stays in use and is flagged. Any other change leaves the approval standing.

## Rules

A workspace switches these on or off. Each change is in the audit trail.

| Rule | Default | Effect |
|---|---|---|
| Every use case has a named owner | On | Cannot be assessed without an owner's email address |
| Approval before going live | On | Only an approved use case can go live; one already in use without approval is flagged |
| Nobody approves their own request | On | The person who asked cannot sign |
| Compliance signs off high-risk use cases | On | High and critical risk need the Compliance lead |
| Compliance signs off use of information about people | On | Personal, health or children's information needs the Compliance lead |
| The Chief executive signs off critical-risk use cases | On | Critical risk also needs the Chief executive |
| Finance signs off every use case | Off | Every approval also needs the Finance lead |
| Benefits are validated by someone else | On | The person who entered a benefit cannot validate it |
| Owners confirm each entry every six months | On | An entry nobody has confirmed or changed for six months is shown as due for review |
| No information about people in public AI tools | On | **Declared policy.** A public tool recorded with personal, health or children's information is flagged. Nothing is stopped |

Every rule except the last is applied inside this register. A step stopped by a rule answers `409 rule_blocked` (or
`403 self_approval_forbidden`) with the rule's id.

## Approvals

A request asks for a use case to be approved, or to be excused from a rule (only the public-tools rule allows this,
and the Compliance lead decides). It lists the roles that must sign: the IT lead always, and others as the rules say.

A person signs, or rejects with a reason, for every role they hold. When the last role signs, an assessed use case
becomes approved. The card cannot be changed while a request is open; the person who asked can withdraw it.

## Roles

| Role | Can |
|---|---|
| Chief executive (`ceo`) | See the Chief executive's view; sign approvals |
| Finance lead (`cfo`) | Set budgets; record cost and usage; validate benefits; see the Finance view; sign approvals |
| IT lead (`cto`) | Register, change, assess, mark live, pause, retire; record cost and usage; see the IT view; read the audit trail; sign approvals |
| Compliance lead (`compliance`) | Switch rules; assess; pause; see the Compliance view; read the audit trail; sign approvals |
| Use-case owner (`owner`) | Propose a use case that names them as owner. For use cases that name their email address: change the card, mark live, pause, record cost and usage, enter benefits, ask for approval |
| Administrator (`administrator`) | Manage people, roles and invitations; change organisation details; export or delete the workspace; read the audit trail |

Everyone in a workspace can read the register, approvals, rules, budgets and figures. Roles are fixed; a workspace
assigns them. The last administrator cannot be removed.

## Cost and usage

One record per use case per month: how many times it was used, how many people used it (optional), what it cost,
and a note saying where the figure came from. A month cannot be in the future or more than 24 months back. Entering a
month again corrects it; the audit trail keeps the earlier figures.

In the API, money is a whole number of millionths of the workspace's currency: `1250000000` is 1,250.00.

## Budgets

A monthly limit for the organisation, a default for each use case, and limits for particular use cases. Each is
compared with the cost recorded for the current month. A limit of 0 means none is set. The console starts to warn at
80% unless that is changed.

## Benefits

An owner enters a claim: type, period, quantity, unit and unit value, evidence, assumptions, and a reference so the
same claim cannot be entered twice. Types: `realised_cost_saving`, `avoided_cost`, `revenue_uplift`,
`capacity_released`, `working_capital`, `quality`, `risk`. Capacity, quality, risk and working-capital benefits are
not money unless Finance converts them when validating.

Finance approves a claim, rejects it or sends it back for correction, and can later mark a validated benefit as
realised. Earlier versions of a corrected claim are kept.

## The four views and their metrics

Chief executive, Finance, IT and Compliance. Each covers a period of whole months: this month, last month, the last
3, 6 (the default) or 12 months, or the year to date. A metric can be broken down by month, use case, business unit,
provider, kind or risk, and a view can be exported as CSV.

| Metric | Definition |
|---|---|
| Use cases, Live, In the pipeline, Paused | Counts of entries that are not retired, by state. When some are retired, the Use cases figure says how many |
| Without a named owner | Entries with no owner email address |
| Live without approval | In use, with no approval recorded here or one that has lapsed |
| Awaiting approval | With an open approval request |
| High or critical risk; Handling information about people | Counts from the cards |
| Flagged by a rule | Breaking a switched-on rule, with no approved exception |
| Due for review | Not confirmed or changed within six months |
| Connected coverage | Entries read from or controlled at their provider, out of all entries. 0% today |
| Uses, AI cost | Sums of the recorded monthly figures, including months recorded for use cases since retired |
| People using AI | People reported for each use case in its latest recorded month, added up. Someone using two counts twice |
| Cost per use | Recorded cost / recorded uses |
| Budget used this month; Over budget this month | Recorded cost for the current month against the limit |
| Claimed, Validated, Realised benefit | Money benefits by state. A benefit counts in the month its period starts |
| Capacity released (hours) | Validated capacity released; not money unless converted |
| Net benefit; Return on AI cost | Validated benefit minus recorded cost; that as a percentage of cost |

A figure that cannot be worked out is shown as N/A, never as zero.

## Workspaces, people and invitations

An installation holds one organisation, in one workspace. The administrator named at install sets it up (name and
currency). Administrators invite colleagues by email address and role, change roles, export everything and can
delete the organisation by typing its name.

Nobody can create their own account. An invited colleague is emailed a temporary password, which works for 7 days,
and sees the invitation after signing in ([the steps](install.md#signing-in-and-inviting-colleagues)). An invitation
lapses after 30 days. The currency (USD, AUD, NZD, GBP, EUR or CAD) cannot be changed once costs or benefits are
recorded. Limits: 1,000 use cases, 200 members and 100 open invitations.

## Audit

Every change is recorded: who, what, when, the outcome and the reason. The trail can be filtered by date, use case
and action, and exported as CSV. Events can be added but not changed.
