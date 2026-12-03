// SPDX-License-Identifier: Apache-2.0
// Diagrams that appear only in the repository's docs, drawn in the same style as the website ones.
import type { IconName } from './icons';
import { arrow, card, fits, icon, iconTile, kicker, lines, noteBar, numBadge, rect, runs, runsWidth, text, tintPanel, wrap, type Diagram, type Theme, type Tone } from './kit';

interface Item {
  icon: IconName;
  tone?: Tone;
  title: string;
  /** A short technical line under the title, in the accent colour. */
  sub?: string;
  body?: string;
}

/** Card with a tile beside its title (and optional accent line), and body text across the full width below. */
function tileCard(t: Theme, x: number, y: number, w: number, h: number, it: Item): string {
  const out = [card(t, x, y, w, h)];
  out.push(iconTile(it.icon, x + 14, y + 14, 34, it.tone));
  fits(it.title, { size: 15.5, weight: 700 }, w - 62 - 12);
  out.push(text(x + 60, y + 36, it.title, { size: 15.5, weight: 700, fill: t.text }));
  let by = y + 70;
  if (it.sub) {
    fits(it.sub, { size: 12.5, mono: true }, w - 28);
    out.push(text(x + 14, by, it.sub, { size: 12.5, weight: 600, fill: t.accent, mono: true }));
    by += 18;
  }
  if (it.body) {
    const ls = wrap(it.body, { size: 13 }, w - 28);
    if (by - y + (ls.length - 1) * 18 + 14 > h) throw new Error(`"${it.title}" card body does not fit`);
    out.push(lines(x + 14, by, ls, 18, { size: 13, fill: t.muted }));
  }
  return out.join('');
}

// ---------- What's inside: one installation ----------

const ENTRIES: Item[] = [
  { icon: 'browser', title: 'Console', sub: 'CloudFront · S3', body: 'Cognito sign-in' },
  { icon: 'users', title: 'Human API', sub: '/api/v1 · JWT', body: 'people and the CLI' },
  { icon: 'bot', title: 'Agent API', sub: '/agent/v1 · AWS IAM', body: 'registered agents only' },
  { icon: 'code', title: 'Deploy API', sub: '/deploy/v1 · AWS IAM', body: 'your CI/CD pipelines' },
];
const SERVICES: Item[] = [
  { icon: 'card', title: 'Registry', body: 'Agent Cards, bindings, coverage evidence' },
  { icon: 'list', title: 'Configuration', body: 'Markdown documents, immutable revisions' },
  { icon: 'shield', title: 'Policy engine', body: 'deny > approve > allow, enterprise ceiling' },
  { icon: 'gauge', title: 'Budgets', body: 'worst-case reservation, usage ledger' },
  { icon: 'approve', title: 'Approvals', body: 'exact-payload sign-off, outbox dispatch' },
  { icon: 'flask', title: 'Releases', body: 'evaluation evidence, verified deployment' },
  { icon: 'key', title: 'IAM controller', body: 'scoped roles, model allowlist, drift' },
  { icon: 'chart', title: 'Reporting', body: 'rollups, dashboards, audit log' },
];
const PERMITS: Item[] = [
  { icon: 'permit', tone: 'violet', title: 'Model permits', body: 'one call each; agents call Bedrock themselves, checked against Bedrock’s logs' },
  { icon: 'tool', title: 'Tool gateway', body: 'fixed adapters: drafts, email, demo tools' },
];
const STORAGE: Item[] = [
  { icon: 'database', title: 'DynamoDB', body: 'registry, config, runs, approvals, ledger, audit, aggregates, outbox' },
  { icon: 'log', tone: 'sky', title: 'S3', body: 'configuration revisions, Bedrock invocation logs (metadata only)' },
];

export const whatsInside: Diagram = {
  name: 'whats-inside',
  title: 'What is inside Agent Control Plane',
  desc:
    'One installation in your AWS account. Four entry points: the console (CloudFront and S3, Cognito sign-in), the human API (/api/v1, JWT), the agent API (/agent/v1, AWS IAM) and the deploy API (/deploy/v1, AWS IAM). ' +
    'Control plane services, all deterministic: registry, configuration, policy engine, budgets, approvals, releases, IAM controller and reporting. ' +
    'Model permits, one per call, with agents calling Amazon Bedrock themselves and their usage checked against Bedrock’s logs; a tool gateway with fixed adapters. ' +
    'Storage in DynamoDB and S3, including Bedrock invocation logs (metadata only).',
  width: 960,
  height: 750,
  body: (t) => {
    const out: string[] = [];
    out.push(rect(24, 24, 912, 702, 20, { fill: 'none', stroke: t.borderStrong, strokeWidth: 1.5, dash: true }));
    out.push(kicker(t, 48, 56, 'Your AWS account · one installation', t.muted));

    // Entry points.
    const ew = (864 - 36) / 4;
    ENTRIES.forEach((e, i) => {
      const x = 48 + i * (ew + 12);
      out.push(tileCard(t, x, 72, ew, 104, e));
      out.push(arrow(t, x + ew / 2, 182, x + ew / 2, 208));
    });

    // Control plane services.
    out.push(tintPanel(t, 48, 214, 864, 278));
    out.push(kicker(t, 68, 244, 'Control plane services'));
    out.push(text(268, 244, 'deterministic: no model makes an authorisation decision', { size: 13, fill: t.muted }));
    const sw = (840 - 36) / 4;
    SERVICES.forEach((s, i) => {
      const x = 60 + (i % 4) * (sw + 12);
      const y = 262 + Math.floor(i / 4) * 114;
      out.push(tileCard(t, x, y, sw, 104, s));
    });

    // Permits and tools; storage.
    const pw = (864 - 16) / 2;
    const py = 532;
    out.push(arrow(t, 48 + pw / 2, 498, 48 + pw / 2, 524));
    out.push(arrow(t, 64 + pw + pw / 2, 498, 64 + pw + pw / 2, 524));
    const group = (x: number, label: string, items: Item[]) => {
      out.push(card(t, x, py, pw, 170, 16));
      out.push(kicker(t, x + 20, py + 30, label));
      items.forEach((it, i) => out.push(compactItem(t, x + 20, py + 50 + i * 58, pw - 40, it)));
    };
    group(48, 'Permits and tools', PERMITS);
    group(64 + pw, 'Storage', STORAGE);
    return out.join('');
  },
};

/** Tile beside a title and up to two lines, for items listed inside a group card. */
function compactItem(t: Theme, x: number, y: number, w: number, it: Item): string {
  fits(it.title, { size: 15, weight: 700 }, w - 60);
  const body = wrap(it.body ?? '', { size: 13 }, w - 60);
  if (body.length > 2) throw new Error(`"${it.title}" text does not fit`);
  return iconTile(it.icon, x, y, 34, it.tone) + text(x + 46, y + 14, it.title, { size: 15, weight: 700, fill: t.text }) + lines(x + 46, y + 32, body, 17, { size: 13, fill: t.muted });
}

// ---------- Demo architecture ----------

export const demoArchitecture: Diagram = {
  name: 'demo-architecture',
  title: 'Interactive demo architecture',
  desc:
    'A visitor’s browser reaches CloudFront. CloudFront serves the console build from a private S3 bucket, and sends /api/* and /demo/* (not cached, cookies forwarded) to an HTTP API with no authorizer. ' +
    'One demo-api Lambda function serves every visitor and stores workspace-scoped items in DynamoDB with a time to live, and workspace configuration in S3 with a one-day expiry.',
  width: 960,
  height: 470,
  body: (t) => {
    const out: string[] = [];
    const nodes: Array<Item & { x: number }> = [
      { x: 24, icon: 'browser', title: 'Visitor browser', body: 'Session in an HttpOnly cookie; no sign-in' },
      { x: 258, icon: 'cloud', title: 'CloudFront', body: '/api/* and /demo/* go to the API, never cached, cookies forwarded' },
      { x: 492, icon: 'arrow', title: 'HTTP API', body: 'No authorizer; demo routes only' },
      { x: 726, icon: 'code', title: 'demo-api Lambda', body: 'One function serves every visitor' },
    ];
    const w = 210;
    const y = 24;
    const h = 150;
    nodes.forEach((nd, i) => {
      out.push(stackCard(t, nd.x, y, w, h, nd));
      if (i > 0) out.push(arrow(t, nodes[i - 1]!.x + w + 2, y + h / 2, nd.x - 4, y + h / 2));
    });

    // CloudFront → console bucket, labelled with the route.
    out.push(arrow(t, 258 + w / 2, y + h + 4, 258 + w / 2, 222));
    out.push(text(258 + w / 2 + 10, 204, '/  (static)', { size: 12.5, weight: 600, fill: t.muted, mono: true }));
    out.push(stackCard(t, 258, 226, w, 150, { icon: 'database', title: 'Console bucket', body: 'Private S3; the same console build as the product' }));


    // Lambda → workspace storage.
    out.push(arrow(t, 726 + w / 2, y + h + 4, 726 + w / 2, 222));
    out.push(tintPanel(t, 492, 226, 444, 150));
    out.push(kicker(t, 512, 256, 'Per-visitor workspace'));
    const store: Item[] = [
      { icon: 'database', title: 'DynamoDB', body: 'Workspace-scoped items, deleted by TTL' },
      { icon: 'log', tone: 'sky', title: 'S3', body: 'Workspace configuration, one-day expiry' },
    ];
    store.forEach((s, i) => out.push(stackCardCompact(t, 504 + i * 216, 268, 204, 96, s)));

    // Isolation note.
    const parts = [
      { s: 'Isolation: ', fill: t.text, weight: 700 },
      { s: 'every key, index and cursor carries the visitor’s workspace; sessions end after 30 minutes idle', fill: t.muted, weight: 600 },
    ];
    out.push(noteBar(t, 24, 400, 912, 46));
    const tw = runsWidth(parts, 13.5);
    if (tw + 30 > 880) throw new Error('demo-architecture: note too long');
    const x0 = 480 - (tw + 28) / 2;
    out.push(icon('lock', x0, 414, 18, t.muted), runs(x0 + 28, 428, parts, { size: 13.5 }));
    return out.join('');
  },
};

/** The site's check card layout: tile on top, then title, then body. */
function stackCard(t: Theme, x: number, y: number, w: number, h: number, it: Item): string {
  const body = wrap(it.body ?? '', { size: 13.5 }, w - 32);
  if (100 + (body.length - 1) * 19 + 10 > h) throw new Error(`"${it.title}" card body does not fit`);
  fits(it.title, { size: 16, weight: 700 }, w - 32);
  return card(t, x, y, w, h) + iconTile(it.icon, x + 16, y + 16, 38, it.tone) + text(x + 16, y + 78, it.title, { size: 16, weight: 700, fill: t.text }) + lines(x + 16, y + 100, body, 19, { size: 13.5, fill: t.muted });
}
/** Tile beside title and body, for cards inside a panel. */
function stackCardCompact(t: Theme, x: number, y: number, w: number, h: number, it: Item): string {
  const body = wrap(it.body ?? '', { size: 13 }, w - 32);
  if (68 + (body.length - 1) * 18 + 10 > h) throw new Error(`"${it.title}" card body does not fit`);
  return card(t, x, y, w, h) + iconTile(it.icon, x + 14, y + 14, 34, it.tone) + text(x + 58, y + 36, it.title, { size: 15.5, weight: 700, fill: t.text }) + lines(x + 14, y + 68, body, 18, { size: 13, fill: t.muted });
}

// ---------- Fleet test: the five commands ----------

const STEPS: Array<{ icon: IconName; title: string; cmd: string; body: string }> = [
  { icon: 'cloud', title: 'Up', cmd: 'fleet up', body: 'Installs ACP and releases 20 test agents' },
  { icon: 'play', title: 'Start', cmd: 'fleet start', body: 'Agents call the model for 10 minutes at most' },
  { icon: 'list', title: 'Report', cmd: 'fleet report --wait', body: 'Agents, ACP and Bedrock’s logs must agree' },
  { icon: 'chart', title: 'Look around', cmd: '', body: 'The console stays up until you remove it' },
  { icon: 'x', title: 'Down', cmd: 'fleet down', body: 'Removes the installation and its roles' },
];

export const fleetTest: Diagram = {
  name: 'fleet-test',
  title: 'Fleet test steps',
  desc:
    'Five steps: pnpm fleet up installs ACP and releases 20 test agents; pnpm fleet start lets the agents call the model for 10 minutes at most; ' +
    'pnpm fleet report --wait checks that the agents, ACP and Bedrock’s logs agree; you look around the console, which stays up until you remove it; pnpm fleet down removes the installation and its roles.',
  width: 960,
  height: 268,
  body: (t) => {
    const out: string[] = [];
    out.push(tintPanel(t, 24, 24, 912, 220));
    const cw = (912 - 24 - 4 * 12) / 5;
    STEPS.forEach((s, i) => {
      const x = 36 + i * (cw + 12);
      const y = 36;
      out.push(card(t, x, y, cw, 196));
      out.push(iconTile(s.icon, x + 14, y + 16, 38));
      out.push(numBadge(t, x + cw - 24, y + 26, i + 1));
      out.push(text(x + 14, y + 80, s.title, { size: 17, weight: 700, spacing: -0.17, fill: t.text }));
      fits(s.cmd, { size: 12, mono: true }, cw - 28);
      if (s.cmd) out.push(text(x + 14, y + 101, s.cmd, { size: 12, weight: 600, fill: t.accent, mono: true }));
      const body = wrap(s.body, { size: 13.5 }, cw - 28);
      if (body.length > 3) throw new Error(`fleet-test: "${s.title}" text too long`);
      out.push(lines(x + 14, y + 126, body, 19, { size: 13.5, fill: t.muted }));
    });
    return out.join('');
  },
};
