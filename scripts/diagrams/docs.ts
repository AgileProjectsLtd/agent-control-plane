// SPDX-License-Identifier: Apache-2.0
// Diagrams that appear only in the repository's docs, drawn in the same style as the website ones.
import type { IconName } from './icons';
import { arrow, card, fits, icon, iconTile, kicker, lines, noteBar, rect, runs, runsWidth, text, tintPanel, wrap, type Diagram, type Theme, type Tone } from './kit';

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
  { icon: 'browser', title: 'Console', sub: 'CloudFront · S3', body: 'Sign-in with Amazon Cognito, by invitation; the register, approvals, rules, budgets and four role views' },
  { icon: 'code', title: 'API', sub: '/api/v1 · JWT', body: 'The routes the console uses; each request is checked against the caller’s role in a workspace' },
];
const SERVICES: Item[] = [
  { icon: 'lock', title: 'Workspace', body: 'your organisation: one per installation' },
  { icon: 'users', title: 'People', body: 'members, roles and invitations' },
  { icon: 'card', title: 'Register', body: 'use cases with named owners, purpose and risk' },
  { icon: 'play', title: 'Lifecycle', body: 'idea to live, paused, retired: recorded decisions' },
  { icon: 'shield', title: 'Rules', body: 'ten switches that block steps or flag entries' },
  { icon: 'approve', title: 'Approvals', body: 'sign-off by role before going live' },
  { icon: 'log', title: 'Usage and cost', body: 'monthly figures per use case, entered by people' },
  { icon: 'gauge', title: 'Budgets', body: 'monthly limit compared with recorded cost' },
  { icon: 'trend', title: 'Benefits', body: 'claimed by owners, validated by Finance' },
  { icon: 'chart', title: 'Reporting', body: 'four role views, worked out on request' },
  { icon: 'list', title: 'Settings', body: 'organisation, budgets, rules: every version kept' },
  { icon: 'check', title: 'Audit', body: 'append-only record of every change' },
];
const STORAGE: Item[] = [
  { icon: 'database', title: 'DynamoDB', body: 'registry, config, ledger, audit: all keyed by workspace' },
  { icon: 'log', tone: 'sky', title: 'S3', body: 'use-case cards and settings, stored by content hash' },
];

export const whatsInside: Diagram = {
  name: 'whats-inside',
  title: 'What is inside Agent Control Plane',
  desc:
    'One installation in your own AWS account, for one organisation. Two entry points: the console (CloudFront and S3, sign-in with Amazon Cognito, by invitation) and the API (/api/v1, JWT). ' +
    'Twelve services: workspace, people, register, lifecycle, rules, approvals, usage and cost, budgets, benefits, reporting, settings and audit. ' +
    'Storage in four DynamoDB tables and an S3 bucket of use-case cards and settings. Nothing here calls or runs an AI tool. One connection, in a function of its own, finds the AI agents in the same AWS account and switches a linked one off; every other entry is declared by its owner.',
  width: 960,
  height: 804,
  body: (t) => {
    const out: string[] = [];
    out.push(rect(24, 24, 912, 756, 20, { fill: 'none', stroke: t.borderStrong, strokeWidth: 1.5, dash: true }));
    out.push(kicker(t, 48, 56, 'One installation', t.muted));

    // Entry points.
    const ew = (864 - 12) / 2;
    ENTRIES.forEach((e, i) => {
      const x = 48 + i * (ew + 12);
      out.push(tileCard(t, x, 72, ew, 122, e));
      out.push(arrow(t, x + ew / 2, 200, x + ew / 2, 226));
    });

    // Services.
    out.push(tintPanel(t, 48, 232, 864, 392));
    out.push(kicker(t, 68, 262, 'Services'));
    out.push(text(160, 262, 'a record of what is declared: nothing here calls or hosts an AI tool', { size: 13, fill: t.muted }));
    const sw = (840 - 36) / 4;
    SERVICES.forEach((s, i) => {
      const x = 60 + (i % 4) * (sw + 12);
      const y = 280 + Math.floor(i / 4) * 114;
      out.push(tileCard(t, x, y, sw, 104, s));
    });

    // Storage.
    const py = 664;
    out.push(arrow(t, 480, 630, 480, 656));
    out.push(card(t, 48, py, 864, 92, 16));
    out.push(kicker(t, 68, py + 30, 'Storage'));
    const iw = (864 - 40 - 16) / 2;
    STORAGE.forEach((it, i) => out.push(compactItem(t, 68 + i * (iw + 16), py + 44, iw, it)));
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
