// SPDX-License-Identifier: Apache-2.0
// The words of the emails Cognito sends. Cognito calls this function just before it sends an invitation or a code,
// with the placeholders it will fill in, and sends the text it gets back. The function holds no permission to
// anything, makes no call to any service, reads no data and logs nothing about the person: if it cannot write the
// text it says so in one line and Cognito sends the template stored on the user pool instead.
import { CONSOLE_ADDRESS_METADATA, EMAIL_LIMITS, LAMBDA_ENV, LIMITS, codeEmail, invitationEmail, safeConsoleAddress, type CodePurpose, type EmailText } from '@acp/contracts';

/** The part of Cognito's custom-message event this function reads and writes. */
export interface CustomMessageEvent {
  triggerSource?: string;
  request?: { codeParameter?: string; usernameParameter?: string | null; clientMetadata?: Record<string, string> | null };
  response?: { emailSubject?: string | null; emailMessage?: string | null; smsMessage?: string | null };
}

const INVITATION = 'CustomMessage_AdminCreateUser';
const PURPOSES: Record<string, CodePurpose> = {
  CustomMessage_ForgotPassword: 'reset-password',
  CustomMessage_UpdateUserAttribute: 'confirm-address',
  CustomMessage_VerifyUserAttribute: 'confirm-address',
  CustomMessage_Authentication: 'sign-in',
  CustomMessage_SignUp: 'verify',
  CustomMessage_ResendCode: 'verify',
};

/**
 * The email for one event, or nothing when the event is not one this function writes for.
 *
 * Where the console is: the address the installation was given (a custom domain) when there is one. Otherwise, for
 * an invitation only, the address the API passed along when it made the account; making an account takes AWS
 * credentials, so that address comes from the installation itself. For every other email the passed-along address is
 * ignored: anyone can ask Cognito for a password-reset code for any address, and must not be able to choose a link
 * that then arrives in an email from the organisation.
 */
export function writeEmail(event: CustomMessageEvent, env: Record<string, string | undefined>): EmailText | undefined {
  const code = event.request?.codeParameter;
  if (!code) return undefined;
  const installed = safeConsoleAddress(env[LAMBDA_ENV.consoleAddress]);
  if (event.triggerSource === INVITATION) {
    const username = event.request?.usernameParameter;
    if (!username) return undefined;
    const consoleAddress = installed ?? safeConsoleAddress(event.request?.clientMetadata?.[CONSOLE_ADDRESS_METADATA]);
    return invitationEmail({ username, password: code, days: LIMITS.temporaryPasswordDays, consoleAddress });
  }
  const purpose = event.triggerSource ? PURPOSES[event.triggerSource] : undefined;
  return purpose ? codeEmail({ code, purpose, consoleAddress: installed }) : undefined;
}

export const handler = async (event: CustomMessageEvent): Promise<CustomMessageEvent> => {
  try {
    const text = writeEmail(event, process.env);
    // Cognito quietly sends its own default for a text over its limits; the stored template is better than that.
    if (text && event.response && text.subject.length <= EMAIL_LIMITS.subject && text.html.length <= EMAIL_LIMITS.body) {
      event.response.emailSubject = text.subject;
      event.response.emailMessage = text.html;
    }
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', message: 'email text not written; Cognito sends the stored template', triggerSource: event?.triggerSource, error: (e as Error).name }));
  }
  return event;
};
