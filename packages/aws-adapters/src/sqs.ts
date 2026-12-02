// SPDX-License-Identifier: Apache-2.0
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import type { QueueMessage, QueuePublisher } from '@acp/core';

export interface SqsClientLike {
  send(command: object): Promise<Record<string, unknown>>;
}

/** Publishes ACP-owned control messages (approval dispatch, telemetry). Never agent work. */
export class SqsQueuePublisher implements QueuePublisher {
  private readonly client: SqsClientLike;
  constructor(private readonly urls: Partial<Record<'approvals' | 'telemetry', string>>, client?: SqsClientLike) {
    this.client = client ?? (new SQSClient({}) as unknown as SqsClientLike);
  }
  async publish(queue: 'approvals' | 'telemetry', msg: QueueMessage): Promise<void> {
    const url = this.urls[queue];
    if (!url) throw new Error(`queue ${queue} is not configured`);
    await this.client.send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify(msg), MessageAttributes: { type: { DataType: 'String', StringValue: msg.type } } }));
  }
}
