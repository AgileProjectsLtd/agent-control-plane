# Reference

What ACP holds and how each part behaves. People use the console; the same operations are in the API under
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
| `dataCategories` | Any of `public`, `internal`, `confidential`, `financial`, `personal`, `health`, `children`. ACP holds these labels, never the information |
| `benefitMethod` | How its value will be measured (a benefit type) |
| `recordUrl` | A link to its record somewhere else, such as a provider's admin console |
| `tags` | Free labels |

A card also has free-text notes, and can be exported as a file.

**On screen.** The Use cases page shows your list as a grid of cards: owner and supplier, what it is for, risk,
kinds of information, who approved it, its coverage label, anything that needs attention, and last month's recorded
usage and cost against the monthly limit. A gap is shown as a gap ("No owner yet", "Not yet approved", "No figures
recorded"). A switch changes the page to a list with sortable columns; the choice is remembered in that browser.
A use case's own page opens with its card, beside where it stands: its stage, the next step and, for a linked
entry, what AWS reports.

### Choosing the risk level

The form asks five yes-or-no questions, and each answer sets the level. The person can still choose a different one. Only the level is kept, not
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
What it is for, Risk and In use already are required. A name already in your list stops that row, so loading the
same file twice adds nothing.

## Lifecycle

| State | Meaning | How it gets there |
|---|---|---|
| `idea` | Proposed | Registering without "already in use" |
| `assessed` | Someone has looked at what it is for, what it handles and its risk | `assess` |
| `approved` | Every required role has signed | The last sign-off on an approval request |
| `live` | In use | `go-live`; or registering with "already in use" |
| `paused` | Recorded as switched off, with a reason | `pause`; `resume` returns it to live, or to the stage it had reached if it was paused before going live |
| `retired` | No longer used; history kept | `retire` |

Every live use case of one business unit or one provider can be paused in one step. `review` records that an entry
is still accurate. None of these steps acts on the tool itself, with one exception: pausing, resuming or retiring an
entry linked to an [AWS agent](#aws-agents) switches that agent off or on. Because such an agent can be taking
requests whatever ACP says, an entry linked to one can be paused at any stage, not only when it is live.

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
| The Chief Executive signs off critical-risk use cases | On | Critical risk also needs the Chief Executive |
| Finance signs off every use case | Off | Every approval also needs the Finance lead |
| Benefits are validated by someone else | On | The person who entered a benefit cannot validate it |
| Owners confirm each entry every six months | On | An entry nobody has confirmed or changed for six months is shown as due for review |
| No information about people in public AI tools | On | **Declared policy.** A public tool recorded with personal, health or children's information is flagged. Nothing is stopped |

Every rule except the last is applied inside ACP. A step stopped by a rule answers `409 rule_blocked` (or
`403 self_approval_forbidden`) with the rule's id.

## Approvals

A request asks for a use case to be approved, or to be excused from a rule (only the public-tools rule allows this,
and the Compliance lead decides). It lists the roles that must sign: the IT lead always, and others as the rules say.

A person signs, or rejects with a reason, for every role they hold. When the last role signs, an assessed use case
becomes approved. The card cannot be changed while a request is open; the person who asked can withdraw it.

## Roles

| Role | Can |
|---|---|
| Chief Executive (`ceo`) | See the Chief Executive's view; sign approvals |
| Finance lead (`cfo`) | Set budgets; record cost and usage; validate benefits; see the Finance view; sign approvals |
| IT lead (`cto`) | Add, change, assess, mark live, pause, retire; record cost and usage; see and refresh the AWS agents page, link and unlink agents; see the IT view; read the audit trail; sign approvals |
| Compliance lead (`compliance`) | Switch rules; assess; pause; see the Compliance view; read the audit trail; sign approvals |
| Use-case owner (`owner`) | Propose a use case that names them as owner. For use cases that name their email address: change the card, mark live, pause, record cost and usage, enter benefits, ask for approval |
| Administrator (`administrator`) | Manage people, roles and invitations; change organisation details; export or delete the workspace. Also everything the other roles can do, except sign an approval: that takes the role the approval is waiting for, which an administrator can give to themselves or to someone else on the People page |

Everyone in a workspace can read the list of use cases, approvals, rules, budgets and figures. Roles are fixed; a workspace
assigns them. The last administrator cannot be removed.

## Cost and usage

One record per use case per month: how many times it was used, how many people used it (optional), what it cost,
and a note saying where the figure came from. A month cannot be in the future or more than 24 months back. Entering a
month again corrects it; the audit trail keeps the earlier figures.

In the API, money is a whole number of millionths of the workspace's currency: `1250000000` is 1,250.00.

For an entry linked to an [AWS agent](#aws-agents), the number of times it was used is read from AWS once a day, for
this month and last month. Which figure counts:

- **Nobody has typed a figure for the month.** The reading is the figure, shown as "read from AWS".
- **A person typed a figure.** Theirs is kept. The reading is shown beside it and never replaces it.
- **A person leaves "Times used" empty when saving cost.** The reading is used.

The cost recorded here and the number of people are never read. A reading does not count as a correction of the
month. An [estimate of the agent's cost at AWS](#estimated-cost-at-aws) is shown beside these figures, in US
dollars; it is never put into this record.

## AWS agents

The "AWS agents" page lists the Amazon Bedrock agents and Amazon Bedrock AgentCore runtimes found in the AWS account
this installation runs in. The IT lead and the administrator see it. It is refreshed once a day and by "Refresh
now". If part of the account could not be read, the page says which part, and that agents may be missing.

| On the page | Meaning |
|---|---|
| In your list | Linked to a use case. The link is what makes the entry `connected` or `enforced` |
| Not in your list | Running in the account, and nobody has listed it. Also flagged on the IT view |
| Add to your list | Opens a new entry with the name, kind and region filled in. Owner, purpose and risk are still asked for |
| Link to an entry | Ties the agent to a use case that already exists. One agent, one entry |
| No longer listed by AWS | It was found before and is gone now. A linked entry says so |

A linked entry has an "At AWS" section with what AWS last reported:

| What AWS reports | Meaning |
|---|---|
| Taking requests | The agent answers |
| Refusing requests | The agent is switched off |
| Partly switched off | Some of a Bedrock agent's aliases refuse requests and some do not |
| Not known | AWS could not be asked, or did not answer |

**Pausing or retiring** a linked entry switches its agent off; **resuming** switches it back on. How:

- **A Bedrock agent**: each alias is set to refuse requests. Resuming restores only the aliases that were accepting
  before, so an alias someone had already closed stays closed.
- **An AgentCore runtime**: one statement that denies every request is added to the runtime's access policy. Whatever
  else is in that policy is kept. Resuming removes that statement and nothing else.

After each change ACP asks AWS for the state and reports what AWS says. The outcome is one of:

| Outcome | What you see |
|---|---|
| Applied | "Switched off at AWS" (or back on). AWS confirmed it |
| Partly applied | The entry is paused; some of it did not change at AWS. Shown on the entry, with "Try again" |
| Not applied | The entry is paused; AWS refused or could not be reached. Shown on the entry, with "Try again" |
| Read only | This installation may read but not switch. The entry is paused; switch the agent off at AWS |

The decision is recorded whatever happens at AWS, and so is the outcome. The daily check also compares every linked
entry with AWS and flags any that differ: a paused entry whose agent is taking requests again, for example.

**What switching off does and does not do.** AWS refuses new requests to the agent. Work already under way may
finish. It does not stop code that calls a model directly without going through the agent, anything in another AWS
account, or anything outside AWS. It deletes nothing, and it changes no permissions of your people or systems.

Limits worth knowing:

- A Bedrock agent with no alias has nothing to switch, so its entry is `connected`, not `enforced`.
- An alias made after the switch-off takes requests. The daily check then reports the agent as partly switched off.
- If AWS does not let a Bedrock agent's built-in test alias be closed, the entry says "partly applied".
- A runtime's endpoints need no change of their own: the statement on the runtime covers them.
- With `--agent-tag`, only agents carrying that tag at AWS can be switched. The others are `connected`.

A link cannot be removed while ACP is holding its agent off: resume the entry first. Nothing is switched by a rule,
a budget or a schedule. Only a person pausing, resuming or retiring an entry does it.

### Estimated cost at AWS

For every agent found, the page shows an estimate of what it cost at AWS this month and last month, in US dollars.
A linked entry shows the same under "At AWS", with the usage behind it, and its card shows the month's figure. It is
read once a day and by "Refresh now", in `full` and in `read-only`.

| Kind | Usage read from Amazon CloudWatch | Multiplied by |
|---|---|---|
| Bedrock agent | Model tokens in and out, for each model the agent called (`InputTokenCount`, `OutputTokenCount`) | AWS's standard on-demand list price for a token of that model in that region |
| AgentCore runtime | Hours of processing and of memory (`CPUUsed-vCPUHours`, `MemoryUsed-GBHours`) | AWS's consumption rate for the runtime's platform version and processor type |

Prices are read from AWS's public price list each time. No price is built into ACP.

**It is an estimate, not your bill.**

- List prices only. No discount, credit, free tier or tax is in it.
- For a Bedrock agent it counts model tokens only: not knowledge bases, guardrails, cached tokens or anything else
  the agent calls. Tokens are priced at the standard rate; CloudWatch does not say if some were charged at another
  (batch, priority, long-context).
- For an AgentCore runtime it counts compute only: not the model calls its code makes, and not other AgentCore
  services such as memory, gateway or the browser tool.
- AWS's usage figures can run an hour or more behind, and AWS says its bill may differ from them.
- It is in US dollars whatever currency your workspace uses. It is shown beside the cost recorded for a use case and
  is never added to it or set against a [budget](#budgets).

Where there is no figure, the page says why and shows no number in its place:

| It says | Meaning |
|---|---|
| AWS reports no usage figures | CloudWatch lists no such figures for the agent. A Bedrock agent only publishes them if its own role may write metrics, and CloudWatch stops listing figures two weeks after the last one. A figure read earlier for the month is kept |
| Price not found | The usage is shown, and no price is put on it |
| ..., plus usage with no price found | Part was priced. The total leaves the rest out, and the entry lists it |

A price is "not found" when:

- **The model's name does not match.** AWS's price list names a model in words ("Nova Micro"); CloudWatch reports an
  identifier (`amazon.nova-micro-v1:0`). AWS publishes no table tying one to the other. ACP prices a model only when
  the identifier, with the provider, date and version taken off, is exactly the price list's name, and exactly one
  standard price carries that name. `amazon.nova-micro-v1:0` is priced as "Nova Micro".
  `meta.llama3-3-70b-instruct-v1:0` is not priced, because the list says "Llama 3.3 70B". Nothing is matched by
  resemblance.
- **The runtime reserves capacity**, or runs on instances from a capacity provider. AWS charges those by what is
  reserved, which the usage figures do not show.
- **The price list could not be read**, or the installation is outside the standard AWS partition.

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

Chief Executive, Finance, IT and Compliance. Each covers a period of whole months: this month, last month, the last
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
lapses after 30 days. The currency (USD, SGD, AUD, MYR, INR, CNY, KRW or JPY) cannot be changed once costs or benefits are
recorded. Limits: 1,000 use cases, 200 members and 100 open invitations.

## Audit

Every change is recorded: who, what, when, the outcome and the reason. The trail can be filtered by date, use case
and action, and exported as CSV. Events can be added but not changed.
