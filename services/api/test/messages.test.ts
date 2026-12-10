// SPDX-License-Identifier: Apache-2.0
// The function Cognito asks for the words of its emails, run with events of the shape Cognito documents.
// No AWS call is made (the function makes none); nothing here is AWS evidence.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handler, writeEmail, type CustomMessageEvent } from '../src/messages';

const event = (triggerSource: string, clientMetadata?: Record<string, string>): CustomMessageEvent => ({
  triggerSource,
  request: { codeParameter: '{####}', usernameParameter: triggerSource === 'CustomMessage_AdminCreateUser' ? '{username}' : null, clientMetadata },
  response: { smsMessage: null, emailMessage: null, emailSubject: null },
});
const ADDRESS = 'https://d111111abcdef8.cloudfront.net';

afterEach(() => {
  delete process.env.ACP_CONSOLE_ADDRESS;
  vi.restoreAllMocks();
});

describe('the words of the emails', () => {
  it('an invitation gets a "Sign in" button to the address the API passed along', async () => {
    const out = await handler(event('CustomMessage_AdminCreateUser', { consoleAddress: ADDRESS }));
    expect(out.response?.emailSubject).toMatch(/invited/);
    expect(out.response?.emailMessage).toContain('{username}');
    expect(out.response?.emailMessage).toContain('{####}');
    expect(out.response?.emailMessage).toMatch(new RegExp(`<a href="${ADDRESS}"[^>]*>Sign in</a>`));
    // Without an address it says who has it.
    expect((await handler(event('CustomMessage_AdminCreateUser'))).response?.emailMessage).toContain('The person who invited you has the address');
  });

  it('the installation\'s own address wins over one passed along', () => {
    const env = { ACP_CONSOLE_ADDRESS: 'https://register.example.org' };
    const html = writeEmail(event('CustomMessage_AdminCreateUser', { consoleAddress: ADDRESS }), env)!.html;
    expect(html).toContain('https://register.example.org');
    expect(html).not.toContain(ADDRESS);
  });

  it('a password-reset email never takes its link from the request: anyone can ask for one for any address', async () => {
    const out = await handler(event('CustomMessage_ForgotPassword', { consoleAddress: 'https://evil.example.com' }));
    expect(out.response?.emailSubject).toMatch(/reset/);
    expect(out.response?.emailMessage).toContain('{####}');
    expect(out.response?.emailMessage).not.toMatch(/evil|<a /);
    // With the console on its own domain, the installation's address is given.
    process.env.ACP_CONSOLE_ADDRESS = 'https://register.example.org';
    const own = await handler(event('CustomMessage_ForgotPassword', { consoleAddress: 'https://evil.example.com' }));
    expect(own.response?.emailMessage).toContain('<a href="https://register.example.org"');
    expect(own.response?.emailMessage).not.toContain('evil');
  });

  it('each kind of code email has its own subject', () => {
    const subject = (source: string) => writeEmail(event(source), {})?.subject;
    expect(subject('CustomMessage_ForgotPassword')).toMatch(/reset your/);
    expect(subject('CustomMessage_UpdateUserAttribute')).toMatch(/confirm your email address/);
    expect(subject('CustomMessage_VerifyUserAttribute')).toMatch(/confirm your email address/);
    expect(subject('CustomMessage_Authentication')).toMatch(/sign-in code/);
    expect(subject('CustomMessage_ResendCode')).toMatch(/verification code/);
    expect(subject('CustomMessage_SignUp')).toMatch(/verification code/);
  });

  it('hands the event back untouched when it cannot write the text, so Cognito sends its stored template', async () => {
    const unknown = event('CustomMessage_SomethingNew');
    expect(await handler(structuredClone(unknown))).toEqual(unknown);
    const noCode: CustomMessageEvent = { triggerSource: 'CustomMessage_ForgotPassword', request: {}, response: {} };
    expect(await handler(structuredClone(noCode))).toEqual(noCode);
    // An invitation Cognito would refuse (no username placeholder to put in) is left alone too.
    const noName: CustomMessageEvent = { triggerSource: 'CustomMessage_AdminCreateUser', request: { codeParameter: '{####}' }, response: {} };
    expect(await handler(structuredClone(noName))).toEqual(noName);
    // It never throws, whatever it is handed: a thrown error would stop the invitation being sent at all.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { triggerSource: 'CustomMessage_ForgotPassword', get request(): never { throw new TypeError('broken'); } } as unknown as CustomMessageEvent;
    expect(await handler(broken)).toBe(broken);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0]![0])).not.toMatch(/@|\{####\}/);
  });
});
