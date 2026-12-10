// SPDX-License-Identifier: Apache-2.0
// How people get in: by invitation only. The console offers no way to make an account, and tells the person
// inviting what the sign-in service did for the address they typed.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { invitedMessage, signInLink } from '../src/pages/People';
import { ApiError } from '../src/api';
import { problemText } from '../src/errors';

const SRC = join(import.meta.dirname, '..', 'src');
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));

describe('inviting a colleague', () => {
  it('says whether an email went out, in words that match what happened', () => {
    expect(invitedMessage('sam@example.org', 'created')).toBe('sam@example.org is invited and has been emailed a temporary password. Send them the address above.');
    expect(invitedMessage('sam@example.org', 'resent')).toMatch(/emailed a new temporary password/);
    expect(invitedMessage('sam@example.org', 'exists')).toMatch(/already have an account, so no email was sent/);
    // The local test server emails nobody.
    expect(invitedMessage('sam@example.org', undefined)).toMatch(/no email goes out/);
  });

  it('says so when the invitation could not be emailed, and that it was not recorded', () => {
    const p = problemText(new ApiError(503, 'dependency_unavailable', 'the invitation could not be emailed, so it was not recorded; try again', 'req-1'));
    expect(p.message).toBe('The invitation could not be emailed, so it was not recorded. Try again in a moment.');
    expect(problemText(new ApiError(503, 'dependency_unavailable', 'storage timed out', 'req-2')).message).toBe('Agent Control Plane is busy. Wait a moment and try again.');
  });

  it('gives the console address to pass on', () => {
    expect(signInLink('https://register.example.org')).toBe('https://register.example.org/');
  });
});

describe('there is no signing up', () => {
  it('the console never sends anyone to a page that makes an account, and never offers to', () => {
    for (const file of files(SRC).filter((f) => /\.tsx?$/.test(f))) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/\/signup|createAccount|create-account|Create an account|sign up|Sign up/);
    }
    expect(readFileSync(join(SRC, 'auth.ts'), 'utf8')).toContain('/oauth2/authorize?');
  });
});
