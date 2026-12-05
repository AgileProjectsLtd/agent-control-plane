#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Dependency-free secret, privacy and branding scanner for tracked files and (optionally) Git history.
// Usage: node scripts/security/secret-scan.mjs [--history] [--root DIR] [--json FILE]
// Exit code 1 when any finding of severity "high" is present.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const root = args.includes('--root') ? args[args.indexOf('--root') + 1] : process.cwd();
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : undefined;
const history = args.includes('--history');

// Placeholder values that are deliberately fake and safe to publish.
// 210987654321 and the AROAUNBOUND… role id below are made-up test values that remain only in Git history.
const ALLOWED_ACCOUNTS = new Set(['111111111111', '123456789012', '000000000000', '999999999999', '222222222222', '333333333333', '444444444444', '555555555555', '000000000001', '210987654321']);
// Synthetic test domains (x.org, y.org, b.co) are used only in unit-test fixtures; .example is a reserved ending.
const DCO_TRAILER = /^Signed-off-by: [^<>\n]+ <[^<>\s]+@[^<>\s]+>$/;
const ALLOWED_EMAIL = /@(agentcontrolplane\.app|example\.(org|com|net)|[a-z0-9-]+\.example|anthropic\.com|users\.noreply\.github\.com|x\.org|y\.org|b\.co)$/i;

const RULES = [
  { id: 'aws-access-key-id', severity: 'high', re: /\b(AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}\b/g, allow: (m) => /^AROA(SIM|EXAMPLE|ABCDEFGHIJKLMNOP|DIFFERENT|OTHER|UNBOUND0)/.test(m) },
  { id: 'aws-secret-access-key', severity: 'high', re: /aws_?secret_?access_?key\s*[:=]\s*['"]?[A-Za-z0-9/+]{40}/gi },
  { id: 'private-key', severity: 'high', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g },
  { id: 'github-token', severity: 'high', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g },
  { id: 'slack-token', severity: 'high', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { id: 'generic-password-assignment', severity: 'medium', re: /\b(?:password|passwd|secret|api[_-]?key)\s*[:=]\s*['"][^'"\s]{8,}['"]/gi, allow: (m) => /placeholder|example|changeme|dummy|REPLACE/i.test(m) },
  { id: 'aws-account-id', severity: 'medium', re: /(?<![\d.])\d{12}(?![\d.])/g, allow: (m) => ALLOWED_ACCOUNTS.has(m), context: /(arn:aws|account|::\d{12}:|:\d{12}:)/i },
  { id: 'email-address', severity: 'medium', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, allow: (m) => ALLOWED_EMAIL.test(m) || /@(sha256|vitest|types|acp|aws-sdk|smithy|astrojs|vitejs|eslint|playwright|aws-crypto|cyclonedx|aws-cdk)\b/i.test(m) || /\.(png|svg|js|ts|mjs)$/i.test(m) },
  // The public repository owner in GitHub URLs is expected; anything else naming the organisation or people is flagged.
  { id: 'internal-organisation-reference', severity: 'medium', re: /(?<!github\.com\/)agileprojects(?!ltd(?:\/|\.github\.io\/)agent-control-plane\b)|charles\.allen/gi },
  { id: 'ai-session-link', severity: 'low', re: /claude\.ai\/code\/session_[A-Za-z0-9]+/g },
  { id: 'obsolete-branding', severity: 'medium', re: /useCasecontrol\.tools|use-case-control\.tools|agentcontrolplane\.(?!app\b)[a-z]{2,}/gi },
];

function scanText(text, where, findings) {
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(line))) {
        const match = m[0];
        if (rule.allow?.(match)) continue;
        if (rule.context && !rule.context.test(line)) continue;
        findings.push({ rule: rule.id, severity: rule.severity, where: `${where}:${i + 1}`, excerpt: redact(match) });
      }
    }
  });
}
const redact = (s) => (s.length <= 8 ? s : `${s.slice(0, 4)}…${s.slice(-2)} (${s.length} chars)`);
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

const findings = [];
const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
for (const f of files) {
  if (f === 'pnpm-lock.yaml' || f.endsWith('scripts/security/secret-scan.mjs')) continue;
  let buf;
  try {
    buf = readFileSync(join(root, f));
  } catch {
    continue;
  }
  if (isBinary(buf)) {
    findings.push({ rule: 'binary-file-review', severity: 'low', where: f, excerpt: `${buf.length} bytes` });
    continue;
  }
  scanText(buf.toString('utf8'), f, findings);
}
if (history) {
  const log = execFileSync('git', ['-C', root, 'log', '--all', '-p', '--format=COMMIT %H%n%an <%ae>%n%B', '--', '.', ':(exclude)pnpm-lock.yaml', ':(exclude)scripts/security/secret-scan.mjs'], { encoding: 'utf8', maxBuffer: 1 << 30 });
  // DCO sign-off trailers in commit messages are public by design (.github/CONTRIBUTING.md); diff lines never match (prefix).
  // An author identity is accepted only when that exact identity has signed off somewhere in the history.
  const lines = log.split('\n');
  const signedOff = new Set(lines.filter((l) => DCO_TRAILER.test(l)).map((l) => l.slice('Signed-off-by: '.length)));
  let commit = '';
  let authorLine = false;
  for (const line of lines) {
    if (line.startsWith('COMMIT ')) { commit = line.slice(7, 19); authorLine = true; scanText(line, `history:${commit}`, findings); continue; }
    if (authorLine) { authorLine = false; if (signedOff.has(line)) continue; }
    if (DCO_TRAILER.test(line)) continue;
    scanText(line, `history:${commit}`, findings);
  }
}
const counts = findings.reduce((a, f) => ((a[`${f.severity}:${f.rule}`] = (a[`${f.severity}:${f.rule}`] ?? 0) + 1), a), {});
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ root, history, counts, findings }, null, 2));
console.log(JSON.stringify(counts, null, 2));
for (const f of findings.filter((x) => x.severity !== 'low').slice(0, 200)) console.log(`${f.severity.padEnd(6)} ${f.rule.padEnd(32)} ${f.where}  ${f.excerpt}`);
process.exit(findings.some((f) => f.severity === 'high') ? 1 : 0);
