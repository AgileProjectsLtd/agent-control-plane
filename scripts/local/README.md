# Local server

A server for development and browser tests. It runs the product in one process on in-memory storage and serves the
built console from `apps/console/dist`. Everything is lost when it stops. It is never deployed, and nothing in it is
connected to a real system.

Build the console once first: `pnpm --filter @acp/console build`.

| Command | What you get | Default port |
| --- | --- | --- |
| `pnpm dev` | The service as a new customer meets it: four test people, no workspaces yet. | 8787 |
| `pnpm dev -- --demo` | The same, plus a ready-made workspace for a made-up organisation, Riverbend Health. | 8787 |
| `pnpm dev -- --interactive-demo` | The anonymous interactive demo: each visitor gets a private copy of Riverbend Health. | 8787 |
| `pnpm dev -- --interactive-demo --base-path /demo` | The interactive demo served under `/demo/`, as the public website serves it. | 8787 |

Options: `--port <n>` (or the `PORT` environment variable), `--host <address>` (default `127.0.0.1`).
`--demo` and `--interactive-demo` cannot be combined. The browser tests in `tests/e2e` start all four on ports 8788
(plain), 8791 (`--demo`), 8789 (interactive demo) and 8790 (interactive demo under `/demo`).

Riverbend Health and all of its people, use cases and figures are fictional (`config/demo`). Every monthly figure
is recorded with the source `synthetic-demo`.

## Hosted-style service (`pnpm dev`, `pnpm dev -- --demo`)

### Signing in

There is no password and no sign-in service. The browser says who it is with one request header:

```
x-acp-dev-user: alex
```

This is not authentication. A missing or unknown name gets `401`. No other header, cookie or token is read. To
choose a workspace, send its id in `x-acp-workspace`, exactly as against the hosted service; someone with one
workspace can leave it out, someone with several gets `400 workspace_required` until they choose.

### Test people

| Name to send | Person | Address | Starts as |
| --- | --- | --- | --- |
| `alex` | Alex Morgan | alex@example.org | Confirmed address, no workspace: can create one. |
| `sam` | Sam Rivera | sam@example.org | Confirmed address, no workspace: invite this address, then accept as Sam. |
| `jordan` | Jordan Lee | jordan@example.org | Confirmed address, no workspace. |
| `casey` | Casey Wright | casey@example.org | Address not confirmed: cannot create a workspace or accept an invitation yet. |

With `--demo` these are added:

- Sam has an invitation to Riverbend Health waiting (role: owner).
- Jordan belongs to two workspaces, to try switching: Riverbend Health (role: cfo) and a new, empty one called
  Harbour Dental Group, which Jordan created and still has to set up.
- The eleven people of Riverbend Health can sign in. One for each role:

  | Name to send | Person | Role |
  | --- | --- | --- |
  | `demo-ceo` | Helen Marsh, Chief Executive | ceo |
  | `demo-cfo` | Marcus Oyelaran, Chief Financial Officer | cfo |
  | `demo-cto` | Priya Raman, Chief Information Officer | cto |
  | `demo-compliance` | Tom Ashby, Head of Risk and Compliance | compliance |
  | `demo-owner` | Sarah Lindqvist, Director of Nursing | owner |
  | `demo-administrator` | Jo Petrakis, IT Service Manager | administrator |

  and five more owners of use cases: `grace-nakamura`, `daniel-okafor`, `leila-haddad`, `ben-whitlock`,
  `amir-soltani`. Their addresses end in `@riverbend.example`.

### URLs

| URL | What it returns |
| --- | --- |
| `GET /local/info` | `{ data: { local: true, label, demo, demoWorkspaceId } }`. `label` is the warning the console shows; `demoWorkspaceId` is Riverbend Health's id with `--demo`, otherwise `null`. |
| `GET /local/users` | `{ data: [{ userId, displayName, email, emailVerified, title?, note? }] }`: everyone who can sign in. |
| `POST /local/users` | Adds a test person or changes one. Body: `{ userId, email, displayName?, emailVerified? }` (`emailVerified` defaults to `true`). Use it to act out signing up, or to confirm Casey's address. Only this server's own pages may call it. |
| `GET /config.json` | `{ mode: "local", apiUrl: "" }` |
| `/api/v1/...` | The product's API, unchanged. |
| anything else | The console, with every unknown path answered by `index.html`. |

Every response carries `x-acp-local-demo: true`.

### A first run through

1. `GET /api/v1/me` as `alex`: no workspaces, no invitations.
2. `POST /api/v1/workspaces` as `alex` with `{ "name": "Northside Clinic", "currency": "AUD" }`: Alex becomes its
   administrator and holds the four executive roles.
3. `POST /api/v1/invitations` as `alex` with `{ "email": "sam@example.org", "roles": ["owner"] }`.
4. `GET /api/v1/me` as `sam`: the invitation is listed. `POST /api/v1/invitations/{id}/accept` as `sam`.
5. Sign in as `jordan`, create a second workspace and invite Sam to it too; after accepting, Sam must send
   `x-acp-workspace` to say which workspace a request is for.

## Interactive demo (`pnpm dev -- --interactive-demo`)

This is the same entry point a demo installation deploys (`@acp/demo`), so there is no header sign-in:
`/local/info` answers `{ data: { local: false } }` and `/config.json` answers `{ mode: "demo", apiUrl: "" }`
(`apiUrl` is the base path, for example `"/demo"`, when one is set).

1. `POST /demo/v1/session` starts a visit. It sets the cookie `acp_demo` and returns
   `{ data: { role, roleLabel, actor, workspace, asOf, csrfToken, release, banner } }`. The visitor starts as the
   chief executive. `GET /demo/v1/session` returns the same for a visit that is already under way.
2. Every request that changes something must send the token back in the `x-acp-csrf` header, and come from this
   server's own address.
3. `PUT /demo/v1/session/role` with `{ "role": "cfo" }` changes who the visitor is acting as. The roles are `ceo`,
   `cfo`, `cto`, `compliance`, `owner` and `administrator`; each is one named person of Riverbend Health.
4. From then on `/api/v1/...` behaves as it does for that person in the product. `GET /api/v1/me` lists the
   visitor's one workspace, so `x-acp-workspace` is optional.
5. `POST /demo/v1/session/reset` with `{ "confirm": true }` gives the visitor a fresh copy;
   `DELETE /demo/v1/session` ends the visit.

A few things answer `403` with a message that starts "Not available in the demo": creating or deleting a
workspace, inviting people, accepting or declining invitations, and changing or removing members. A visitor's copy
expires on its own (two hours after it was made, or thirty minutes after its last use).

With `--base-path /demo`, everything above sits under the prefix (`/demo/config.json`, `/demo/demo/v1/session`,
`/demo/api/v1/me`), the cookie is limited to that path, and anything outside it answers `404`.

## For tests

`harness.ts` gives the hosted-style service without a network port:

```ts
const h = createHarness();                           // alex, sam, jordan, casey; no workspaces
const workspaceId = await createWorkspace(h, 'alex'); // scenario.ts
await joinWorkspace(h, workspaceId, 'alex', 'sam', ['owner']);
const res = await h.as('sam', workspaceId).get('/api/v1/use-cases');
```

`scenario.ts` also has `registerLiveUseCase` (takes a use case from idea to live through the API) and
`seedRiverbend` (adds Riverbend Health the way `--demo` does). `h.root` is the shared context every workspace
lives in; `h.addPerson` adds someone who can sign in.
