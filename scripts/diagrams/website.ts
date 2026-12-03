// SPDX-License-Identifier: Apache-2.0
// The three diagrams that also appear on the project website (StackDiagram, RequestFlow and ControlLayers
// components). Keep their wording in step with the site: the same idea is drawn the same way in both places.
import { card, fits, flowArrow, icon, iconTile, kicker, lines, NIGHT, noteBar, numBadge, pill, rect, runs, runsWidth, text, textWidth, tintPanel, wrap, type Diagram, type Tone } from './kit';
import type { IconName } from './icons';

// ---------- How ACP fits: the control plane on top of your agents, in your AWS account ----------

const CAPS = ['Registry', 'Identity', 'Policies', 'Budgets', 'Approvals', 'Dashboards'];
const AGENTS = [
  { name: 'Invoice review', runtime: 'Lambda' },
  { name: 'Support triage', runtime: 'ECS' },
  { name: 'Contract review', runtime: 'AgentCore' },
  { name: 'Sales proposals', runtime: 'Lambda' },
  { name: 'Code review', runtime: 'ECS' },
];

export const howAcpFits: Diagram = {
  name: 'how-acp-fits',
  title: 'How Agent Control Plane fits',
  desc:
    'Agent Control Plane sits on top of your agents and provides the registry, identity, policies, budgets, approvals and dashboards. ' +
    'Your agents, such as invoice review on Lambda, support triage on ECS and contract review on AgentCore, keep your code, runtime and schedule. ' +
    'Everything runs in your own AWS account and your data stays there. Agent Control Plane controls your agents and never runs them.',
  width: 960,
  height: 372,
  ownBackground: true,
  defs: () =>
    '<linearGradient id="hero" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#050a22"/><stop offset="1" stop-color="#0a1647"/></linearGradient>' +
    '<radialGradient id="hero-a" cx="0.88" cy="-0.08" r="0.75"><stop offset="0" stop-color="rgba(36,89,245,0.6)"/><stop offset="1" stop-color="rgba(36,89,245,0)"/></radialGradient>' +
    '<radialGradient id="hero-b" cx="0.04" cy="0.04" r="0.55"><stop offset="0" stop-color="rgba(124,92,255,0.36)"/><stop offset="1" stop-color="rgba(124,92,255,0)"/></radialGradient>' +
    '<radialGradient id="hero-c" cx="0.5" cy="1.12" r="0.6"><stop offset="0" stop-color="rgba(62,197,255,0.3)"/><stop offset="1" stop-color="rgba(62,197,255,0)"/></radialGradient>' +
    '<linearGradient id="acp-bar" x1="0" y1="0" x2="1" y2="0.2"><stop offset="0" stop-color="#1f4fe0"/><stop offset="0.48" stop-color="#2e6bff"/><stop offset="1" stop-color="#2fa8f5"/></linearGradient>' +
    '<linearGradient id="agent" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(255,255,255,0.14)"/><stop offset="1" stop-color="rgba(255,255,255,0.07)"/></linearGradient>' +
    '<linearGradient id="wire" gradientUnits="userSpaceOnUse" x1="0" y1="96" x2="0" y2="156"><stop offset="0" stop-color="#7fd8ff"/><stop offset="1" stop-color="rgba(127,216,255,0.25)"/></linearGradient>' +
    '<filter id="glow" x="-10%" y="-40%" width="120%" height="220%"><feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#2e6bff" flood-opacity="0.6"/></filter>',
  body: () => {
    const W = 960;
    const out: string[] = [];
    for (const f of ['hero', 'hero-a', 'hero-b', 'hero-c']) out.push(rect(0, 0, W, 372, 20, { fill: `url(#${f})` }));

    // Control plane bar with its capabilities.
    out.push(`<rect x="24" y="24" width="912" height="72" rx="18" fill="url(#acp-bar)" stroke="rgba(255,255,255,0.14)" filter="url(#glow)"/>`);
    out.push(text(44, 69, 'Agent Control Plane', { size: 24, weight: 760, spacing: -0.48, fill: NIGHT.text }));
    let right = 916;
    for (const c of [...CAPS].reverse()) {
      const w = textWidth(c, { size: 13.5, weight: 650 }) + 24;
      right -= w;
      out.push(rect(right, 45, w, 30, 15, { fill: 'rgba(5,10,34,0.46)', stroke: 'rgba(255,255,255,0.22)' }));
      out.push(text(right + w / 2, 64.5, c, { size: 13.5, weight: 650, fill: NIGHT.text, anchor: 'middle' }));
      right -= 8;
    }
    if (right < 44 + textWidth('Agent Control Plane', { size: 24, weight: 760 }) + 24) throw new Error('how-acp-fits: capabilities overlap the title');

    // Agents panel, wires from the bar to each agent.
    out.push(rect(24, 136, 912, 118, 18, { fill: 'rgba(255,255,255,0.06)', stroke: NIGHT.line }));
    const gap = 10;
    const cw = (912 - 32 - gap * 5) / 6;
    [...AGENTS, null].forEach((a, i) => {
      const x = 40 + i * (cw + gap);
      const cx = x + cw / 2;
      out.push(`<path d="M${cx} 96V156" stroke="url(#wire)" stroke-width="2"/>`);
      out.push(`<circle cx="${cx}" cy="98" r="3.5" fill="#bfeaff"/>`);
      const name = a ? a.name : '+ your next agent';
      fits(name, { size: 13.5, weight: 650 }, cw - 18);
      if (a) out.push(rect(x, 156, cw, 58, 12, { fill: 'url(#agent)', stroke: 'rgba(255,255,255,0.2)' }));
      else out.push(rect(x, 156, cw, 58, 12, { fill: 'none', stroke: 'rgba(255,255,255,0.34)', dash: true }));
      out.push(text(x + 12, 180, name, { size: 13.5, weight: 650, fill: a ? NIGHT.text : NIGHT.muted }));
      out.push(
        a
          ? `<circle cx="${x + 15.5}" cy="197" r="6.5" fill="rgba(95,227,161,0.2)"/><circle cx="${x + 15.5}" cy="197" r="3.5" fill="#5fe3a1"/>`
          : `<circle cx="${x + 15.5}" cy="197" r="3.5" fill="none" stroke="${NIGHT.muted}" stroke-width="1.5"/>`,
      );
      out.push(text(x + 26, 201.5, a ? a.runtime : 'Any runtime', { size: 12.5, fill: NIGHT.muted }));
    });
    out.push(text(40, 240, 'Your agents', { size: 12.5, weight: 700, spacing: 1.25, fill: NIGHT.text, upper: true }));
    out.push(text(920, 240, 'Your code, your runtime, your schedule', { size: 13.5, fill: NIGHT.muted, anchor: 'end' }));

    // Your AWS account, then the caption.
    out.push(rect(24, 266, 912, 38, 12, { fill: 'rgba(5,10,34,0.5)', stroke: 'rgba(255,255,255,0.26)', dash: true }));
    out.push(runs(480, 290, [{ s: 'Your AWS account', fill: '#dbe4ff', weight: 650 }, { s: ' · your data stays here', fill: NIGHT.muted, weight: 450 }], { size: 13.5, anchor: 'middle' }));
    out.push(text(480, 344, 'Controls your agents. Never runs them.', { size: 18, weight: 650, fill: NIGHT.text, anchor: 'middle' }));
    return out.join('');
  },
};

// ---------- Request flow: how one controlled request is decided ----------

const CHECKS: Array<{ icon: IconName; title: string; body: string }> = [
  { icon: 'key', title: 'Identity', body: 'Which agent is asking? Proven by its AWS IAM role.' },
  { icon: 'shield', title: 'Policy', body: 'Is this allowed? Denied unless a policy says yes.' },
  { icon: 'gauge', title: 'Budget', body: 'Can it afford it? The worst-case cost is reserved first.' },
];

export const requestFlow: Diagram = {
  name: 'request-flow',
  title: 'How a request is decided',
  desc:
    'Your agent asks to call a model or use a tool. Agent Control Plane checks three things in order: identity (which agent is asking, proven by its AWS IAM role), ' +
    'policy (denied unless a policy says yes) and budget (the worst-case cost is reserved first). The answer is allowed, needs approval or denied. ' +
    'On an allowed model call your agent calls Amazon Bedrock itself, and its usage is checked against Bedrock’s log afterwards. Every decision is recorded in the audit trail.',
  width: 960,
  height: 376,
  body: (t) => {
    const out: string[] = [];
    const top = 24;
    const h = 220;
    const mid = top + h / 2;

    // Start: the agent asks.
    out.push(rect(24, top, 150, h, 16, { fill: 'url(#night)', shadow: true }), rect(24, top, 150, h, 16, { fill: 'url(#night-glow)' }));
    out.push(icon('bot', 44, mid - 62, 26, NIGHT.text));
    const head = wrap('Your agent asks', { size: 16.5, weight: 700 }, 112);
    out.push(lines(44, mid + 6, head, 21, { size: 16.5, weight: 700, fill: NIGHT.text }));
    out.push(lines(44, mid + 6 + head.length * 21 + 2, wrap('to call a model or use a tool', { size: 14.5 }, 112), 20, { size: 14.5, fill: NIGHT.muted }));
    out.push(flowArrow(t, 189, mid));

    // The three checks.
    const px = 204;
    const pw = 524;
    out.push(tintPanel(t, px, top, pw, h));
    const cw = (pw - 24 - 24) / 3;
    CHECKS.forEach((c, i) => {
      const x = px + 12 + i * (cw + 12);
      const y = top + 12;
      out.push(card(t, x, y, cw, h - 24));
      out.push(iconTile(c.icon, x + 16, y + 18, 42));
      out.push(numBadge(t, x + cw - 26, y + 26, i + 1));
      out.push(text(x + 16, y + 90, c.title, { size: 17.5, weight: 700, spacing: -0.17, fill: t.text }));
      const body = wrap(c.body, { size: 14.5 }, cw - 30);
      if (body.length > 4) throw new Error('request-flow: check text too long');
      out.push(lines(x + 16, y + 114, body, 21, { size: 14.5, fill: t.muted }));
    });
    out.push(flowArrow(t, 749, mid));

    // Outcomes.
    const oh = 46;
    const oy = mid - (3 * oh + 20) / 2;
    out.push(pill(t, 'ok', 770, oy, 166, oh, 'Allowed', 'check'));
    out.push(pill(t, 'warn', 770, oy + oh + 10, 166, oh, 'Needs approval', 'approve'));
    out.push(pill(t, 'danger', 770, oy + 2 * (oh + 10), 166, oh, 'Denied', 'x'));

    // What happens next, and the audit trail.
    const notes: Array<{ icon: IconName; parts: Array<{ s: string; fill: string; weight?: number }> }> = [
      {
        icon: 'bot',
        parts: [
          { s: 'Allowed model call: ', fill: t.ok, weight: 700 },
          { s: 'your agent calls Amazon Bedrock itself, and its usage is checked against Bedrock’s log afterwards', fill: t.muted, weight: 600 },
        ],
      },
      { icon: 'list', parts: [{ s: 'Every decision is recorded in the audit trail', fill: t.muted, weight: 600 }] },
    ];
    notes.forEach((nt, i) => {
      const y = top + h + 14 + i * 52;
      out.push(noteBar(t, 24, y, 912, 42));
      const w = runsWidth(nt.parts, 13.5);
      if (w + 30 > 880) throw new Error('request-flow: note too long');
      const x0 = 480 - (w + 28) / 2;
      out.push(icon(nt.icon, x0, y + 12, 18, t.muted));
      out.push(runs(x0 + 28, y + 26, nt.parts, { size: 13.5 }));
    });
    return out.join('');
  },
};

// ---------- Control layers: the four controls on an agent's model calls ----------

const LAYERS: Array<{ icon: IconName; tone: Tone; when: string; by: [string, string]; title: string; body: string }> = [
  {
    icon: 'lock',
    tone: 'cobalt',
    when: 'Always on',
    by: ['Enforced by', 'AWS IAM'],
    title: 'AWS decides which models an agent can reach',
    body: 'Each agent has its own IAM role for sandbox and for production, and the role can call only the models approved for that agent. AWS refuses any other, even if the agent ignores Agent Control Plane.',
  },
  {
    icon: 'permit',
    tone: 'violet',
    when: 'Before every model call',
    by: ['Decided by', 'Agent Control Plane'],
    title: 'A permit before every model call',
    body: 'Policy and budget are checked first, and the worst-case cost is reserved. If the permit is denied, the agent does not make the call. If it is allowed, the agent calls Amazon Bedrock itself and reports what it used.',
  },
  {
    icon: 'log',
    tone: 'sky',
    when: 'After every model call',
    by: ['Recorded by', 'Amazon Bedrock'],
    title: 'Bedrock’s own logs as a second record',
    body: 'Every call Bedrock serves is matched to a permit and to the usage the agent reported, so a call made without a permit shows up. The logs hold metadata only: Agent Control Plane never sees prompts or answers.',
  },
  {
    icon: 'breaker',
    tone: 'amber',
    when: 'On a violation',
    by: ['Applied by', 'Agent Control Plane and AWS IAM'],
    title: 'A circuit breaker',
    body: 'A call without a permit, more usage than was reported or spend past budget stops that agent’s model access: new permits are refused, and roles Agent Control Plane owns get an IAM deny. It stays off until someone resumes it and gives a reason.',
  },
];

const LAYER = { x: 24, w: 912, gap: 14, padY: 20, headW: 214, byW: 150 };

function layerRows() {
  const bodyX = 22 + 46 + 22 + LAYER.headW + 22;
  const byX = LAYER.w - 22 - LAYER.byW;
  const bodyW = byX - 20 - 18 - bodyX;
  let y = 24;
  return LAYERS.map((l) => {
    const title = wrap(l.title, { size: 17, weight: 700 }, LAYER.headW);
    const body = wrap(l.body, { size: 14.5 }, bodyW);
    const by = wrap(l.by[1], { size: 14.5, weight: 650 }, LAYER.byW);
    const inner = Math.max(18 + title.length * 22, body.length * 22, 18 + by.length * 19, 46);
    const row = { l, y, h: inner + 2 * LAYER.padY, title, body, by, bodyX, byX };
    y += row.h + LAYER.gap;
    return row;
  });
}
const ROWS = layerRows();
const LAYERS_H = ROWS.at(-1)!.y + ROWS.at(-1)!.h + 24;

export const controlLayers: Diagram = {
  name: 'control-layers',
  title: 'The four layers of control',
  desc:
    'Four layers govern an agent’s model calls. 1, always on, enforced by AWS IAM: each agent’s role can call only the models approved for it. ' +
    '2, before every model call, decided by Agent Control Plane: a permit checks policy and budget and reserves the worst-case cost; the agent then calls Amazon Bedrock itself and reports what it used. ' +
    '3, after every model call, recorded by Amazon Bedrock: Bedrock’s own logs are matched to permits and reported usage, metadata only. ' +
    '4, on a violation, applied by Agent Control Plane and AWS IAM: a circuit breaker stops the agent’s model access until someone resumes it with a reason.',
  width: 960,
  height: LAYERS_H,
  body: (t) => {
    const out: string[] = [];
    ROWS.forEach((r, i) => {
      const x = LAYER.x;
      const cy = r.y + r.h / 2;
      if (i > 0) out.push(`<path d="M${x + 44} ${r.y - LAYER.gap + 1}V${r.y - 1}" stroke="${t.borderStrong}" stroke-width="2" stroke-linecap="round"/>`);
      out.push(card(t, x, r.y, LAYER.w, r.h, 16));
      out.push(iconTile(r.l.icon, x + 22, cy - 23, 46, r.l.tone));
      // Head: step and when, then the title.
      const headH = 18 + r.title.length * 22;
      const hy = cy - headH / 2;
      out.push(kicker(t, x + 90, hy + 11, `${i + 1} · ${r.l.when}`));
      out.push(lines(x + 90, hy + 34, r.title, 22, { size: 17, weight: 700, spacing: -0.17, fill: t.text }));
      // Body.
      const by0 = cy - (r.body.length * 22) / 2 + 15.5;
      out.push(lines(x + r.bodyX, by0, r.body, 22, { size: 14.5, fill: t.muted }));
      // Who enforces it.
      out.push(`<path d="M${x + r.byX - 20} ${r.y + 16}V${r.y + r.h - 16}" stroke="${t.border}"/>`);
      const byH = 18 + r.by.length * 19;
      const byY = cy - byH / 2;
      out.push(text(x + r.byX, byY + 10, r.l.by[0], { size: 11.5, weight: 700, spacing: 1.15, fill: t.muted, upper: true }));
      out.push(lines(x + r.byX, byY + 31, r.by, 19, { size: 14.5, weight: 650, fill: t.text }));
    });
    return out.join('');
  },
};
