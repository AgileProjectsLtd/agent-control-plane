// SPDX-License-Identifier: Apache-2.0
// Optional real outbound email via Amazon SES v2. Used only by the tool gateway after
// explicit approval. SendEmail has no general idempotency guarantee: callers treat
// ambiguous failures as outcome_unknown and never retry automatically.
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { AcpError, type EmailMessage, type EmailSender } from '@acp/core';

export interface SesClientLike {
  send(command: object): Promise<Record<string, unknown>>;
}

const DEFINITIVE = new Set(['MessageRejected', 'MailFromDomainNotVerifiedException', 'AccountSuspendedException', 'SendingPausedException', 'BadRequestException', 'NotFoundException', 'AccessDeniedException', 'LimitExceededException', 'TooManyRequestsException']);

export class SesEmailSender implements EmailSender {
  private readonly client: SesClientLike;
  constructor(client?: SesClientLike, private readonly configurationSet?: string) {
    this.client = client ?? (new SESv2Client({ maxAttempts: 1 }) as unknown as SesClientLike);
  }
  async send(msg: EmailMessage): Promise<{ messageId: string }> {
    try {
      const out = await this.client.send(
        new SendEmailCommand({
          FromEmailAddress: msg.sender,
          Destination: { ToAddresses: [msg.recipient] },
          Content: { Simple: { Subject: { Data: msg.subject, Charset: 'UTF-8' }, Body: { Text: { Data: msg.body, Charset: 'UTF-8' } } } },
          EmailTags: [{ Name: 'acp-action', Value: msg.idempotencyKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 256) }],
          ...(this.configurationSet ? { ConfigurationSetName: this.configurationSet } : {}),
        }),
      );
      return { messageId: String(out.MessageId ?? 'unknown') };
    } catch (e) {
      const name = (e as { name?: string }).name ?? '';
      // Rejected before acceptance: definitive failure (not sent). Anything else is ambiguous.
      if (DEFINITIVE.has(name)) throw new AcpError('provider_error', `SES rejected the message (${name})`, { status: 422 });
      throw e;
    }
  }
}
