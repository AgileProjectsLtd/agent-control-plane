# Local server

A server for development and browser tests. It runs the product in one process on in-memory storage and serves the
built console. Everything is lost when it stops, and it is never deployed.

Build the console once first: `pnpm --filter @acp/console build`.

| Command | What you get | Default port |
| --- | --- | --- |
| `pnpm dev` | An empty register for development: four test people, no workspaces yet, and anyone may set one up. | 8787 |
| `pnpm dev -- --installed` | The register as an installation behaves: one organisation, set up only by Alex (the administrator "named at install"), joined by invitation. | 8787 |
| `pnpm dev -- --demo` | The same, plus a ready-made workspace for a made-up organisation, Wattlebrook Veterinary Group. | 8787 |
| `pnpm dev -- --interactive-demo` | The anonymous interactive demo: each visitor gets a private copy of Wattlebrook Veterinary Group. | 8787 |
| `pnpm dev -- --interactive-demo --base-path /demo` | The interactive demo served under `/demo/`, as the public website serves it. | 8787 |

Options: `--port <n>` (or the `PORT` environment variable) and `--host <address>` (default `127.0.0.1`). `--demo`,
`--installed` and `--interactive-demo` cannot be combined.

An installation in AWS holds one organisation and nobody can create their own account. The default local server is
looser on purpose: it keeps several organisations so that the tests can prove they are kept apart. No mode here sends
email or makes sign-in accounts.

Wattlebrook Veterinary Group and all of its people, use cases and figures are made up (`config/demo`).

## The register (`pnpm dev`, `pnpm dev -- --installed`, `pnpm dev -- --demo`)

### Signing in

There is no password. The browser says who it is with one request header:

```
x-acp-dev-user: alex
```

This is not authentication. A missing or unknown name gets `401`. To choose a workspace, send its id in
`x-acp-workspace`; someone with one workspace can leave it out, and someone with several gets
`400 workspace_required` until they choose.

### Test people

| Name to send | Person | Address | Starts as |
| --- | --- | --- | --- |
| `alex` | Alex Morgan | alex@example.org | Confirmed address, no workspace: can create one. |
| `sam` | Sam Rivera | sam@example.org | Confirmed address, no workspace: invite this address, then accept as Sam. |
| `jordan` | Jordan Lee | jordan@example.org | Confirmed address, no workspace. |
| `casey` | Casey Wright | casey@example.org | Address not confirmed: cannot create a workspace or accept an invitation yet. |

With `--demo` the server also has a **simulated AWS account** (`config/demo/aws-agents.json`): two made-up agents kept
in memory, so the "AWS agents" page and switching a linked entry off can be tried. Nothing reaches AWS, and the
console labels it "simulated". Without `--demo` there is no connection, and the page says so.

With `--demo` these are added:

- Sam has an invitation to Wattlebrook Veterinary Group waiting (role: owner).
- Jordan belongs to two workspaces, to try switching: Wattlebrook Veterinary Group (role: cfo) and a new, empty one called
  Harbour Dental Group, which Jordan created and still has to set up.
- The eleven people of Wattlebrook Veterinary Group can sign in. One for each role:

  | Name to send | Person | Role |
  | --- | --- | --- |
  | `demo-ceo` | Helen Marsh, Chief Executive | ceo |
  | `demo-cfo` | Marcus Oyelaran, Chief Financial Officer | cfo |
  | `demo-cto` | Priya Raman, Chief Information Officer | cto |
  | `demo-compliance` | Tom Ashby, Head of Risk and Compliance | compliance |
  | `demo-owner` | Sarah Lindqvist, Head of Veterinary Services | owner |
  | `demo-administrator` | Jo Petrakis, IT Service Manager | administrator |

  and five more owners of use cases: `grace-nakamura`, `daniel-okafor`, `leila-haddad`, `ben-whitlock`,
  `amir-soltani`. Their addresses end in `@wattlebrook.example`.

### URLs

| URL | What it returns |
| --- | --- |
| `GET /local/info` | `{ data: { local: true, label, demo, installed, demoWorkspaceId } }`. `label` is the warning the console shows; `installed` is `true` with `--installed`; `demoWorkspaceId` is Wattlebrook Veterinary Group's id with `--demo`, otherwise `null`. |
| `GET /local/users` | `{ data: [{ userId, displayName, email, emailVerified, title?, note? }] }`: everyone who can sign in. |
| `POST /local/users` | Adds a test person or changes one. Body: `{ userId, email, displayName?, emailVerified? }` (`emailVerified` defaults to `true`). Use it to act out a new colleague's account, or to confirm Casey's address. Only this server's own pages may call it. |
| `GET /config.json` | `{ mode: "local", apiUrl: "" }` |
| `/api/v1/...` | The product's API, unchanged. |
| anything else | The console, with every unknown path answered by `index.html`. |

Every response carries `x-acp-local-demo: true`.

## Interactive demo (`pnpm dev -- --interactive-demo`)

This is the entry point the public demo deploys (`@acp/demo`; see [docs/demo.md](../../docs/demo.md)), so there is no
header sign-in: `/local/info` answers `{ data: { local: false } }` and `/config.json` answers
`{ mode: "demo", apiUrl: "" }` (`apiUrl` is the base path, for example `"/demo"`, when one is set).

1. `POST /demo/v1/session` starts a visit as the Chief executive. It sets the cookie `acp_demo` and returns the
   session, including a `csrfToken`. `GET /demo/v1/session` returns the same for a visit under way.
2. Every request that changes something must send that token in the `x-acp-csrf` header.
3. `PUT /demo/v1/session/role` with `{ "role": "cfo" }` changes who the visitor is acting as: `ceo`, `cfo`, `cto`,
   `compliance`, `owner` or `administrator`.
4. From then on `/api/v1/...` behaves as it does for that person in the product.
5. `POST /demo/v1/session/reset` with `{ "confirm": true }` gives a fresh copy; `DELETE /demo/v1/session` ends the
   visit.

Creating or deleting a workspace, inviting people and changing members answer `403` ("Not available in the demo").
A visitor's copy expires two hours after it was made, or thirty minutes after its last use.

With `--base-path /demo`, everything sits under the prefix (`/demo/config.json`, `/demo/demo/v1/session`,
`/demo/api/v1/me`) and anything outside it answers `404`.

## For tests

`harness.ts` gives the same register without a network port:

```ts
const h = createHarness();                           // alex, sam, jordan, casey; no workspaces
// createHarness({ adminEmail: INSTALLED_ADMIN }) behaves as an installation: one organisation, set up by Alex
const workspaceId = await createWorkspace(h, 'alex'); // scenario.ts
await joinWorkspace(h, workspaceId, 'alex', 'sam', ['owner']);
const res = await h.as('sam', workspaceId).get('/api/v1/use-cases');
```

`scenario.ts` also has `registerLiveUseCase` (takes a use case from idea to live through the API) and
`seedWattlebrook` (adds Wattlebrook Veterinary Group the way `--demo` does). `h.root` is the shared context every workspace
lives in; `h.addPerson` adds someone who can sign in.
