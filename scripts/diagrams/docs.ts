// SPDX-License-Identifier: Apache-2.0
// Diagrams that appear only in the repository's docs, drawn in the same style as the website ones.
import type { IconName } from './icons';
import { arrow, card, fits, iconTile, kicker, lines, rect, text, tintPanel, wrap, type Diagram, type Theme, type Tone } from './kit';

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
  { icon: 'browser', title: 'Console', sub: 'CloudFront · S3', body: 'Sign-in with Amazon Cognito, by invitation; the list of use cases, approvals, rules, budgets and four role views' },
  { icon: 'code', title: 'API', sub: '/api/v1 · JWT', body: 'The routes the console uses; each request is checked against the caller’s role in a workspace' },
];
const SERVICES: Item[] = [
  { icon: 'lock', title: 'Workspace', body: 'your organisation: one per installation' },
  { icon: 'users', title: 'People', body: 'members, roles and invitations' },
  { icon: 'card', title: 'Use cases', body: 'each with a named owner, purpose and risk' },
  { icon: 'play', title: 'Lifecycle', body: 'idea to live, paused, retired: recorded decisions' },
  { icon: 'shield', title: 'Rules', body: 'ten switches that block steps or flag entries' },
  { icon: 'approve', title: 'Approvals', body: 'sign-off by role before going live' },
  { icon: 'log', title: 'Usage and cost', body: 'typed in, or read from AWS for linked agents' },
  { icon: 'gauge', title: 'Budgets', body: 'monthly limit compared with recorded cost' },
  { icon: 'trend', title: 'Benefits', body: 'claimed by owners, validated by Finance' },
  { icon: 'chart', title: 'Reporting', body: 'four role views, worked out on request' },
  { icon: 'list', title: 'Settings', body: 'organisation, budgets, rules: every version kept' },
  { icon: 'check', title: 'Audit', body: 'append-only record of every change' },
];
const AWS_AGENTS: Item[] = [
  { icon: 'cloud', title: 'Finds', body: 'Amazon Bedrock agents and AgentCore runtimes in this AWS account' },
  { icon: 'chart', tone: 'sky', title: 'Reads', body: 'requests each month, and an estimated cost at AWS list prices' },
  { icon: 'breaker', title: 'Switches', body: 'a linked agent off and on when a person pauses or resumes its entry' },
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
    'Twelve services: workspace, people, use cases, lifecycle, rules, approvals, usage and cost, budgets, benefits, reporting, settings and audit. ' +
    'Storage in four DynamoDB tables and an S3 bucket of use-case cards and settings. Nothing here calls or runs an AI tool. Beside them, the connection to AWS agents, in a function of its own: it finds Amazon Bedrock agents and AgentCore runtimes in the same AWS account, reads their requests and an estimated cost, and switches a linked one off and on when a person pauses or resumes its entry. It cannot run an agent or call a model.',
  width: 960,
  height: 944,
  body: (t) => {
    const out: string[] = [];
    out.push(rect(24, 24, 912, 896, 20, { fill: 'none', stroke: t.borderStrong, strokeWidth: 1.5, dash: true }));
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
    out.push(text(160, 262, 'nothing here calls or hosts an AI tool', { size: 13, fill: t.muted }));
    const sw = (840 - 36) / 4;
    SERVICES.forEach((s, i) => {
      const x = 60 + (i % 4) * (sw + 12);
      const y = 280 + Math.floor(i / 4) * 114;
      out.push(tileCard(t, x, y, sw, 104, s));
    });

    // Storage, and the connection to AWS agents: side by side under the services.
    const py = 664;
    const hw = (864 - 16) / 2;
    const ph = 232;
    out.push(arrow(t, 48 + hw / 2, 630, 48 + hw / 2, 656));
    out.push(arrow(t, 48 + hw + 16 + hw / 2, 630, 48 + hw + 16 + hw / 2, 656));
    out.push(card(t, 48, py, hw, ph, 16));
    out.push(kicker(t, 68, py + 30, 'Storage'));
    STORAGE.forEach((it, i) => out.push(compactItem(t, 68, py + 50 + i * 62, hw - 40, it)));
    const ax = 48 + hw + 16;
    out.push(card(t, ax, py, hw, ph, 16));
    out.push(kicker(t, ax + 20, py + 30, 'AWS agents'));
    out.push(text(ax + 20 + 104, py + 30, 'it cannot run an agent or call a model', { size: 12, fill: t.muted }));
    AWS_AGENTS.forEach((it, i) => out.push(compactItem(t, ax + 20, py + 50 + i * 60, hw - 40, it)));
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
