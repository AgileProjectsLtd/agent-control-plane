// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { EMAIL_LIMITS, codeEmail, invitationEmail, safeConsoleAddress, type CodePurpose } from '../src/index';

const invite = (consoleAddress?: string) => invitationEmail({ username: '{username}', password: '{####}', days: 7, consoleAddress });

describe('the emails Cognito sends', () => {
  it('the invitation carries both of Cognito\'s placeholders, how long the password lasts, and a button when the address is known', () => {
    const plain = invite();
    expect(plain.subject).toMatch(/invited/);
    expect(plain.html).toContain('{username}');
    expect(plain.html).toContain('{####}');
    expect(plain.html).toContain('7 days');
    expect(plain.html).toContain('The person who invited you has the address to sign in at.');
    expect(plain.html).not.toMatch(/<a /);

    const linked = invite('https://d111111abcdef8.cloudfront.net/');
    expect(linked.html).toMatch(/<a href="https:\/\/d111111abcdef8\.cloudfront\.net"[^>]*>Sign in<\/a>/);
    // The address is also written out, for a reader whose email program does not show buttons.
    expect(linked.html).toContain('Or copy this address into your browser');
    expect(linked.html).not.toContain('The person who invited you has the address');
  });

  it('a code email says what the code is for, and what to do if it was not asked for', () => {
    const purposes: CodePurpose[] = ['reset-password', 'confirm-address', 'sign-in', 'verify'];
    const subjects = purposes.map((purpose) => {
      const m = codeEmail({ code: '{####}', purpose });
      expect(m.html, purpose).toContain('{####}');
      expect(m.html, purpose).toMatch(/gnore this email/);
      expect(m.html, purpose).not.toMatch(/<a /);
      return m.subject;
    });
    expect(new Set(subjects).size).toBe(4);
    expect(codeEmail({ code: '{####}', purpose: 'reset-password' }).html).toContain('your password has not changed');
    expect(codeEmail({ code: '{####}', purpose: 'verify', consoleAddress: 'https://register.example.org' }).html).toContain('<a href="https://register.example.org"');
  });

  it('every email is within Cognito\'s limits and fetches nothing when it is opened', () => {
    const all = [invite(), invite(`https://${'a'.repeat(60)}.example.org/console`), ...(['reset-password', 'confirm-address', 'sign-in', 'verify'] as const).map((purpose) => codeEmail({ code: '{####}', purpose, consoleAddress: 'https://register.example.org' }))];
    for (const m of all) {
      expect(m.subject.length).toBeLessThanOrEqual(EMAIL_LIMITS.subject);
      expect(m.html.length).toBeLessThanOrEqual(EMAIL_LIMITS.body);
      expect(m.html).not.toMatch(/<img|<script|<link|<style|url\(|@import/i);
      // No logo, as asked; the product is named in words.
      expect(m.html).toContain('Agent Control Plane');
    }
  });

  it('only a plain https address becomes a link', () => {
    expect(safeConsoleAddress('https://register.example.org')).toBe('https://register.example.org');
    expect(safeConsoleAddress('https://register.example.org/')).toBe('https://register.example.org');
    expect(safeConsoleAddress('https://example.org/demo/')).toBe('https://example.org/demo');
    for (const bad of [undefined, 42, '', 'register.example.org', 'http://register.example.org', 'https://register.example.org:8443', 'https://user:pw@register.example.org', 'https://register.example.org/?a=b', 'https://register.example.org/#x', 'https://localhost', 'https://register.example.org/"><b>', 'javascript:alert(1)', `https://${'a'.repeat(300)}.example.org`]) {
      expect(safeConsoleAddress(bad), String(bad)).toBeUndefined();
    }
    // An address that is refused leaves the email without a link, never with a broken one.
    expect(invite('https://register.example.org/"><script>').html).not.toMatch(/<a |<script/);
  });
});
