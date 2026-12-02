// SPDX-License-Identifier: Apache-2.0
// DynamoDB-backed resume state in the agent application's OWN table. The AWS SDK v3 is
// provided by the Lambda Node.js runtime, so it is loaded dynamically and not bundled.
import type { PendingState, StateStore } from './agent';

interface DdbModule {
  DynamoDBClient: new (cfg: Record<string, unknown>) => { send(c: unknown): Promise<Record<string, unknown>> };
  GetItemCommand: new (i: unknown) => unknown;
  PutItemCommand: new (i: unknown) => unknown;
  QueryCommand: new (i: unknown) => unknown;
}

const RUNTIME_SDK = '@aws-sdk/client-dynamodb';

type Av = { S?: string };
const toItem = (s: PendingState) => ({
  taskId: { S: s.taskId },
  runId: { S: s.runId },
  actionId: { S: s.actionId },
  status: { S: s.status },
  updatedAt: { S: s.updatedAt },
  ...(s.approvalId ? { approvalId: { S: s.approvalId } } : {}),
  ...(s.outcome ? { outcome: { S: s.outcome } } : {}),
  ...(s.status === 'waiting_approval' ? { pending: { S: 'PENDING' } } : {}),
});
const fromItem = (i: Record<string, Av>): PendingState => ({
  taskId: i.taskId!.S!,
  runId: i.runId!.S!,
  actionId: i.actionId!.S!,
  status: i.status!.S as PendingState['status'],
  updatedAt: i.updatedAt!.S!,
  approvalId: i.approvalId?.S,
  outcome: i.outcome?.S,
});

export class DynamoDbStateStore implements StateStore {
  private mod?: DdbModule;
  private client?: { send(c: unknown): Promise<Record<string, unknown>> };
  constructor(private readonly tableName: string) {}
  private async c() {
    if (!this.mod) {
      this.mod = (await import(RUNTIME_SDK)) as DdbModule;
      this.client = new this.mod.DynamoDBClient({});
    }
    return { m: this.mod, client: this.client! };
  }
  async get(taskId: string) {
    const { m, client } = await this.c();
    const r = await client.send(new m.GetItemCommand({ TableName: this.tableName, Key: { taskId: { S: taskId } }, ConsistentRead: true }));
    return r.Item ? fromItem(r.Item as Record<string, Av>) : undefined;
  }
  async put(s: PendingState) {
    const { m, client } = await this.c();
    await client.send(new m.PutItemCommand({ TableName: this.tableName, Item: toItem(s) }));
  }
  async listPending(limit: number) {
    const { m, client } = await this.c();
    const r = await client.send(new m.QueryCommand({ TableName: this.tableName, IndexName: 'pending', KeyConditionExpression: 'pending = :p', ExpressionAttributeValues: { ':p': { S: 'PENDING' } }, Limit: limit }));
    return ((r.Items as Array<Record<string, Av>>) ?? []).map(fromItem);
  }
}
