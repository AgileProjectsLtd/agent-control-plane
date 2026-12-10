// SPDX-License-Identifier: Apache-2.0
// An estimate of what an agent cost at AWS, shown wherever figures read from AWS are shown. It is always in US
// dollars, always called an estimate, and never added to the cost a person recorded or set against a budget: the
// workspace's own money may be in another currency, and this is not a bill.
import type { AwsAgentCost, AwsCostEstimate, AwsCostLine } from '@acp/contracts';
import { Badge } from '@acp/ui';
import { dateTime, monthLabel } from '../format';

/** What the estimate is and is not, said wherever it is shown in full. */
export const AWS_ESTIMATE_MEANS =
  'An estimate, not your AWS bill: the usage AWS reports for the agent, multiplied by AWS’s public list prices, in US dollars. No discount, credit, free tier or tax is in it. For a Bedrock agent it counts model tokens only (not knowledge bases, guardrails or cached tokens). For an AgentCore runtime it counts compute only (not the model calls its code makes, nor other AgentCore services). AWS’s usage figures can run an hour or more behind.';
/** The same, in a line, for a card. */
export const AWS_ESTIMATE_SHORT = 'Usage AWS reports multiplied by AWS’s list prices, in US dollars. An estimate, not the bill, and not part of the cost recorded here.';

/** US dollars from millionths of a dollar. An amount under a cent is said to be so, not shown as zero. */
export function usd(micros: number): string {
  const v = micros / 1_000_000;
  if (v > 0 && v < 0.01) return 'under US$0.01';
  return `US$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** One month's estimate in a few words. Usage with no price is never shown as zero. */
export function estimateText(e: Pick<AwsCostEstimate, 'known' | 'usdMicros' | 'incomplete'> | undefined): string {
  if (!e || !e.known) return 'AWS reports no usage figures';
  if (e.usdMicros === undefined) return 'usage found, price not found';
  return e.incomplete ? `${usd(e.usdMicros)}, plus usage with no price found` : usd(e.usdMicros);
}

const amount = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits });
const COUNTED: Record<AwsCostLine['unit'], (l: AwsCostLine) => string> = {
  'input-tokens': (l) => `${amount(l.quantity)} tokens in${l.model ? `, model ${l.model}` : ''}`,
  'output-tokens': (l) => `${amount(l.quantity)} tokens out${l.model ? `, model ${l.model}` : ''}`,
  'vcpu-hours': (l) => `${amount(l.quantity, 2)} vCPU-hours of processing`,
  'gb-hours': (l) => `${amount(l.quantity, 2)} GB-hours of memory`,
};

/** One line of an estimate: what was used, and what the price list says it costs or why it has no figure. */
export function lineText(l: AwsCostLine): string {
  const used = COUNTED[l.unit](l);
  if (l.usdMicros === undefined) return `${used}: ${l.unpriced ?? 'price not found'}`;
  return `${used}: ${usd(l.usdMicros)}${l.pricedAs ? ` (priced as “${l.pricedAs}”)` : ''}`;
}

/** The months held, newest first. */
export const monthsOf = (cost: AwsAgentCost | undefined): AwsCostEstimate[] => [...(cost?.months ?? [])].sort((a, b) => b.month.localeCompare(a.month));

/** A few words per month, for a table cell. */
export function AwsCostSummary({ cost, testId }: { cost: AwsAgentCost | undefined; testId?: string }) {
  const months = monthsOf(cost);
  if (months.length === 0) return <span className="acp-muted">Not read yet</span>;
  return (
    <span className="cell-wide" data-testid={testId}>
      {months.map((m) => (
        <span key={m.month} className="cell-sub">
          <span className="acp-muted">{monthLabel(m.month)}:</span> {estimateText(m)}
        </span>
      ))}
      {cost?.simulated ? <span className="acp-muted acp-small cell-sub">Made up (simulated)</span> : null}
    </span>
  );
}

/** Every month with its lines, and what the figure does and does not cover. */
export function AwsCostDetail({ cost }: { cost: AwsAgentCost | undefined }) {
  const months = monthsOf(cost);
  if (months.length === 0) return <span className="acp-muted">Not read yet. It is read with the next look at AWS.</span>;
  return (
    <div data-testid="aws-cost">
      {cost?.simulated ? (
        <p className="acp-small">
          <Badge tone="warn">Simulated</Badge>
        </p>
      ) : null}
      {months.map((m) => (
        <div key={m.month} data-testid={`aws-cost-${m.month}`}>
          <p>
            <strong>{monthLabel(m.month)}:</strong> {estimateText(m)}
            {m.readAt ? <span className="acp-muted acp-small"> · read {dateTime(m.readAt)}</span> : null}
          </p>
          {m.lines.length ? (
            <ul className="acp-small">
              {m.lines.map((l, i) => (
                <li key={`${l.unit}/${l.model ?? ''}/${i}`}>{lineText(l)}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ))}
      <p className="acp-muted acp-small" data-testid="aws-cost-caveat">
        {AWS_ESTIMATE_MEANS} It is shown beside the cost recorded for this use case and is never added to it or to a budget.
      </p>
    </div>
  );
}
