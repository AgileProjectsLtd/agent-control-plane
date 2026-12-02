// SPDX-License-Identifier: Apache-2.0
// Fixed tool adapters. No arbitrary HTTP, no arbitrary code. Adapters receive validated
// input and the trusted catalogue entry; they never see policy or credentials beyond scope.
import type { ToolCatalogueDocument } from '@acp/contracts';
import type { AppContext } from '../ports';
import { AcpError } from '../errors';

export type ToolEntry = ToolCatalogueDocument['tools'][number];

/** Synthetic fixture sets. Contain no real personal, financial or customer data. */
export const FIXTURE_SETS: Record<string, Record<string, unknown>> = {
  invoices: {
    'inv-1001': {
      invoiceId: 'inv-1001',
      supplier: 'Example Supplies Ltd (synthetic)',
      currency: 'USD',
      lines: [
        { sku: 'PAPER-A4', quantity: 10, unitPrice: 4.5 },
        { sku: 'TONER-K', quantity: 1, unitPrice: 89.0 },
      ],
      total: 134.0,
      purchaseOrder: 'po-5001',
      dueDate: '2026-12-31',
      synthetic: true,
    },
    'inv-1002': {
      invoiceId: 'inv-1002',
      supplier: 'Demo Logistics (synthetic)',
      currency: 'USD',
      lines: [{ sku: 'FREIGHT', quantity: 1, unitPrice: 420.0 }],
      total: 480.0,
      purchaseOrder: null,
      dueDate: '2026-12-15',
      synthetic: true,
    },
    'inv-1003': {
      invoiceId: 'inv-1003',
      supplier: 'Sample Services (synthetic)',
      currency: 'USD',
      lines: [{ sku: 'CONSULT', quantity: 8, unitPrice: 150.0 }],
      total: 1200.0,
      purchaseOrder: 'po-5002',
      dueDate: '2027-01-10',
      synthetic: true,
    },
  },
};

export interface ToolExecutionResult {
  result: unknown;
  realSideEffect: boolean;
  externalId?: string;
}

/** True when the adapter can cause an effect outside Agent Control Plane. */
export const adapterHasRealSideEffect = (adapter: ToolEntry['adapter']): boolean => adapter === 'ses-email';

/** Checks resource allowlists before policy evaluation; returns a reason when blocked. */
export function checkResourceAllowlist(tool: ToolEntry, input: Record<string, unknown>): string | null {
  const allow = tool.allowedResourceIds ?? [];
  if (tool.adapter === 'fixture-read') {
    if (!allow.includes(String(input.resourceId))) return `resource ${String(input.resourceId)} is not in the tool allowlist`;
  }
  if (tool.adapter === 'ses-email') {
    const recipient = String(input.recipient).toLowerCase();
    const domain = recipient.split('@')[1] ?? '';
    const ok = allow.some((a) => a.toLowerCase() === recipient || (a.startsWith('@') && a.slice(1).toLowerCase() === domain));
    if (!ok) return 'recipient is not in the tool allowlist';
  }
  return null;
}

export async function executeTool(
  ctx: AppContext,
  tool: ToolEntry,
  input: Record<string, unknown>,
  meta: { idempotencyKey: string; stage: string; sesEnabled: boolean },
): Promise<ToolExecutionResult> {
  switch (tool.adapter) {
    case 'fixture-read': {
      const set = FIXTURE_SETS[tool.fixtureSet ?? ''];
      const record = set?.[String(input.resourceId)];
      if (!record) throw new AcpError('not_found', 'fixture not found', { status: 404 });
      return { result: { fixture: structuredClone(record), synthetic: true }, realSideEffect: false };
    }
    case 'draft-outbox':
      return {
        result: { drafted: true, delivered: false, draft: { ...input }, note: 'Stored as a draft inside Agent Control Plane; not delivered.' },
        realSideEffect: false,
      };
    case 'simulated-email':
      return {
        result: { simulated: true, delivered: false, recipient: input.recipient, subject: input.subject, note: 'Simulated adapter: no email was sent.' },
        realSideEffect: false,
      };
    case 'synthetic-read':
    case 'synthetic-write': {
      // Workspace-local mock records only; never an external system. Demo installations only.
      if (!ctx.installation.demo && !ctx.installation.local) throw new AcpError('tool_not_approved', 'synthetic adapters are only available in demo installations', { status: 403 });
      const recordType = String(input.recordType);
      const recordId = typeof input.recordId === 'string' ? input.recordId : 'latest';
      const key = { pk: `MOCK#${tool.id}#${recordType}`, sk: recordId };
      if (tool.adapter === 'synthetic-read') {
        const existing = await ctx.store.get('runs', key.pk, key.sk);
        return { result: { synthetic: true, recordType, recordId, record: existing?.fields ?? { note: 'fictional record' } }, realSideEffect: false };
      }
      const fields = (input.fields ?? {}) as Record<string, unknown>;
      await ctx.store.put('runs', { ...key, fields, updatedAt: ctx.clock.now().toISOString(), synthetic: true });
      return { result: { synthetic: true, written: true, recordType, recordId, note: 'Workspace-local mock record; no external system was changed.' }, realSideEffect: false };
    }
    case 'ses-email': {
      if (meta.stage !== 'production') throw new AcpError('sandbox_real_side_effect', 'real email is never available in sandbox', { status: 403 });
      if (!meta.sesEnabled || !ctx.email) throw new AcpError('tool_not_approved', 'SES email is not enabled for this installation', { status: 403 });
      if (!tool.sender) throw new AcpError('config_invalid', 'ses-email tool lacks a sender', { status: 503 });
      const { messageId } = await ctx.email.send({
        sender: tool.sender,
        recipient: String(input.recipient),
        subject: String(input.subject),
        body: String(input.body),
        idempotencyKey: meta.idempotencyKey,
      });
      return { result: { delivered: true, messageId }, realSideEffect: true, externalId: messageId };
    }
    default:
      throw new AcpError('unsupported_tool', 'unsupported tool adapter', { status: 404 });
  }
}
