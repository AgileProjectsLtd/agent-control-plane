// SPDX-License-Identifier: Apache-2.0
// The emails Cognito sends for an installation: the invitation, and the codes for a forgotten password or a changed
// address. Written here once, as plain functions, and used twice: by the user pool as its stored templates, and by
// the small function Cognito asks for the text of each email, which is the one that can add the console's address.
// No logo and no remote image: nothing in these emails is fetched from anywhere when they are opened.

/** The key under which the API tells Cognito where the console is when it invites someone. */
export const CONSOLE_ADDRESS_METADATA = 'consoleAddress';

/** Cognito's own limits on an email it sends. */
export const EMAIL_LIMITS = { subject: 140, body: 20_000 } as const;

export interface EmailText {
  subject: string;
  html: string;
}

/** Why a code is being sent. */
export type CodePurpose = 'reset-password' | 'confirm-address' | 'sign-in' | 'verify';

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";
const INK = '#0b1538';
const MUTED = '#47547a';
const COBALT = '#2459f5';
const PAGE = '#f5f7fd';
const LINE = '#d9e0f2';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * An address fit to put in an email as a link: https, a plain host name, nothing else in it that could mislead
 * (no user name, no query, no fragment). Anything else is refused and the email goes out without a link.
 */
export function safeConsoleAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 300) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return undefined;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(url.hostname)) return undefined;
  if (!/^\/[A-Za-z0-9/_-]*$/.test(url.pathname)) return undefined;
  return `https://${url.hostname}${url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '')}`;
}

function frame(o: { preview: string; heading: string; body: string }): string {
  return (
    `<div style="margin:0;padding:32px 16px;background:${PAGE};">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(o.preview)}</div>` +
    `<table role="presentation" align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid ${LINE};border-radius:12px;">` +
    `<tr><td style="padding:32px;font-family:${FONT};font-size:16px;line-height:1.5;color:${INK};">` +
    `<p style="margin:0 0 20px;font-size:13px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${COBALT};">Agent Control Plane</p>` +
    `<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3;font-weight:600;color:${INK};">${esc(o.heading)}</h1>` +
    o.body +
    `</td></tr></table>` +
    `<p style="max-width:560px;margin:16px auto 0;font-family:${FONT};font-size:13px;line-height:1.5;color:${MUTED};text-align:center;">Sent by your organisation&rsquo;s own Agent Control Plane, the list of its AI use cases.</p>` +
    `</div>`
  );
}

const paragraph = (html: string, muted = false) => `<p style="margin:0 0 16px;${muted ? `font-size:14px;color:${MUTED};` : ''}">${html}</p>`;

function button(address: string, label: string): string {
  const href = esc(address);
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 12px;"><tr><td bgcolor="${COBALT}" style="border-radius:8px;">` +
    `<a href="${href}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${esc(label)}</a>` +
    `</td></tr></table>` +
    paragraph(`Or copy this address into your browser: <a href="${href}" style="color:${COBALT};">${href}</a>`, true)
  );
}

function details(rows: Array<[label: string, value: string]>): string {
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;background:${PAGE};border:1px solid ${LINE};border-radius:8px;">` +
    rows
      .map(
        ([label, value]) =>
          `<tr><td style="padding:12px 16px;font-family:${FONT};font-size:14px;color:${MUTED};white-space:nowrap;">${esc(label)}</td>` +
          `<td style="padding:12px 16px;font-family:${MONO};font-size:15px;color:${INK};word-break:break-all;">${value}</td></tr>`,
      )
      .join('') +
    `</table>`
  );
}

/**
 * The invitation. `username` and `password` are the two placeholders Cognito fills in; both must be in the text or
 * Cognito refuses it. With no address to give, the email says who has it.
 */
export function invitationEmail(o: { username: string; password: string; days: number; consoleAddress?: string }): EmailText {
  const address = safeConsoleAddress(o.consoleAddress);
  return {
    subject: 'You have been invited to your organisation’s Agent Control Plane',
    html: frame({
      preview: 'Sign in with the temporary password in this email, then choose your own.',
      heading: 'You have been invited',
      body:
        paragraph('You have been invited to your organisation&rsquo;s Agent Control Plane: the list of where it uses AI, who approved each use, and what each one costs.') +
        details([
          ['Email address', o.username],
          ['Temporary password', o.password],
        ]) +
        (address ? button(address, 'Sign in') : paragraph('The person who invited you has the address to sign in at.')) +
        paragraph(
          `You will be asked to choose your own password the first time you sign in. The temporary password stops working after ${o.days} days; ask for a new invitation if it has lapsed.`,
          true,
        ),
    }),
  };
}

const CODE_TEXT: Record<CodePurpose, { subject: string; heading: string; lead: string; ignore: string }> = {
  'reset-password': {
    subject: 'Your code to reset your Agent Control Plane password',
    heading: 'Reset your password',
    lead: 'Someone asked to reset the password for this address. Type this code into the page that asked for it, then choose a new password.',
    ignore: 'If that was not you, ignore this email: your password has not changed.',
  },
  'confirm-address': {
    subject: 'Your code to confirm your email address',
    heading: 'Confirm your email address',
    lead: 'Type this code into the page that asked for it to confirm that this address is yours.',
    ignore: 'If you did not ask for this, ignore this email.',
  },
  'sign-in': {
    subject: 'Your Agent Control Plane sign-in code',
    heading: 'Your sign-in code',
    lead: 'Type this code into the sign-in page to finish signing in.',
    ignore: 'If you are not signing in, ignore this email and consider changing your password.',
  },
  verify: {
    subject: 'Your Agent Control Plane verification code',
    heading: 'Your verification code',
    lead: 'Type this code into the page that asked for it.',
    ignore: 'If you did not ask for this, ignore this email.',
  },
};

/** An email that carries a code. `code` is the placeholder Cognito fills in. */
export function codeEmail(o: { code: string; purpose: CodePurpose; consoleAddress?: string }): EmailText {
  const t = CODE_TEXT[o.purpose];
  const address = safeConsoleAddress(o.consoleAddress);
  return {
    subject: t.subject,
    html: frame({
      preview: t.lead,
      heading: t.heading,
      body:
        paragraph(esc(t.lead)) +
        `<p style="margin:0 0 20px;padding:16px;background:${PAGE};border:1px solid ${LINE};border-radius:8px;font-family:${MONO};font-size:28px;font-weight:600;letter-spacing:0.2em;text-align:center;color:${INK};">${o.code}</p>` +
        paragraph(esc(t.ignore), true) +
        (address ? paragraph(`The console is at <a href="${esc(address)}" style="color:${COBALT};">${esc(address)}</a>`, true) : ''),
    }),
  };
}
