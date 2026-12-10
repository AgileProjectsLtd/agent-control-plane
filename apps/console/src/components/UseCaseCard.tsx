// SPDX-License-Identifier: Apache-2.0
// The use-case card: one use of AI on one card. Who answers for it first, then what it is for and what it
// touches, then where it stands and what was recorded for it last month. The small card is a tile in the grid
// of use cases; the full card heads the use case's own page. It shows what ACP holds and says so where a field
// is empty: a gap is never hidden.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { USE_CASE_TYPE_LABELS, type ActivityRecord, type AwsAgentCost, type UseCaseSummary } from '@acp/contracts';
import { Avatar, Badge, Meter, type Tone } from '@acp/ui';
import { money, monthLabel } from '../format';
import { APPROVAL_LABEL, COVERAGE_TONE, DATA_LABEL, RISK_LABEL, RISK_TONE, STATE_LABEL, STATE_TONE, coverageHelp, coverageLabel, roleList } from '../words';
import { budgetTone, readFromAws } from './ActivityPanel';
import { AWS_ESTIMATE_SHORT, estimateText } from './AwsCost';

/** One month's recorded figures for a use case, and the monthly limit its cost is set against (0: no limit set). */
export interface CardFigures {
  month: string;
  record?: Pick<ActivityRecord, 'uses' | 'activeUsers' | 'costMicros' | 'source'>;
  limitMicros: number;
}

type Approved = Pick<UseCaseSummary, 'approval' | 'approvalCurrent' | 'signoffs' | 'state'>;

/** Who approved it, or where approval stands, in a few words. */
export function approvalLine(u: Approved): { text: string; tone: Tone } {
  const signoffs = u.signoffs ?? [];
  const signed = signoffs.filter((x) => x.decision === 'approve').map((x) => x.role);
  const waiting = signoffs.filter((x) => !x.decision).map((x) => x.role);
  switch (u.approval) {
    case 'approved':
      return { text: `${signed.length ? roleList(signed) : 'Approved'}${u.approvalCurrent === false ? ' · details changed since' : ''}`, tone: 'ok' };
    case 'pending':
      return { text: waiting.length ? `Waiting for ${roleList(waiting)}` : APPROVAL_LABEL.pending, tone: 'warn' };
    case 'rejected':
      return { text: APPROVAL_LABEL.rejected, tone: 'danger' };
    case 'lapsed':
      return { text: APPROVAL_LABEL.lapsed, tone: 'warn' };
    default:
      // In use with nobody having approved it is worth a second look; an idea is simply not there yet.
      return { text: APPROVAL_LABEL.none, tone: u.state === 'live' || u.state === 'paused' ? 'warn' : 'neutral' };
  }
}

/** True when the month's recorded cost is over the monthly limit. Never true without a limit. */
export const overBudget = (f: CardFigures | undefined): boolean => Boolean(f?.record && f.limitMicros > 0 && f.record.costMicros > f.limitMicros);

/** The month's cost against its limit, as the sentence a screen reader hears and the meter shows. */
export function costLine(f: CardFigures, currency: string): { text: string; percent: number | null } {
  const spent = f.record?.costMicros ?? 0;
  if (f.limitMicros <= 0) return { text: `${cardMoney(spent, currency)} · no limit set`, percent: null };
  const percent = Math.round((spent / f.limitMicros) * 100);
  return { text: `${cardMoney(spent, currency)} of ${cardMoney(f.limitMicros, currency)} monthly limit${percent > 100 ? ' · over the limit' : ''}`, percent };
}

/** An amount as a card shows it: whole units from 1,000 up, so that a long figure still fits on a small card. */
export function cardMoney(micros: number, currency: string): string {
  return Math.abs(micros) >= 1_000_000_000 ? money(Math.round(micros / 1_000_000) * 1_000_000, currency).replace(/\.00$/, '') : money(micros, currency);
}

const count = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : n.toLocaleString('en-US'));

const TOP: Partial<Record<UseCaseSummary['state'], string>> = { idea: ' uc-card__top--early', assessed: ' uc-card__top--early', paused: ' uc-card__top--paused', retired: ' uc-card__top--retired' };

function Person({ name, role, tone, missing, title }: { name: string; role: string; tone: 'sky' | 'violet'; missing?: boolean; title?: string }) {
  return (
    <li className={missing ? 'uc-card__who--missing' : undefined} title={title}>
      <Avatar name={missing ? '?' : name} tone={tone} />
      <span className="uc-card__who">
        <span className="uc-card__who-name">{name}</span>
        <span className="uc-card__who-role">{role}</span>
      </span>
    </li>
  );
}

function Figures({ figures, currency, simulated, awsCost }: { figures: CardFigures; currency: string; simulated: boolean; awsCost?: AwsAgentCost }) {
  const r = figures.record;
  // The estimate for the same month as the recorded figures, when a look at AWS has read one.
  const estimate = awsCost?.months.find((m) => m.month === figures.month);
  const cost = costLine(figures, currency);
  return (
    <div className="uc-card__figures" data-testid="card-figures" data-month={figures.month}>
      <p className="uc-card__h">{monthLabel(figures.month)}, as recorded</p>
      {r ? (
        <>
          <dl className="uc-card__stats">
            <div>
              <dt>Times used{readFromAws(r) ? (simulated ? ' (simulated AWS)' : ' (read from AWS)') : ''}</dt>
              <dd>{count(r.uses)}</dd>
            </div>
            <div>
              <dt>People using it</dt>
              <dd className={r.activeUsers === null ? 'na' : undefined}>{count(r.activeUsers)}</dd>
            </div>
          </dl>
          <div className="uc-card__cost">
            <p>
              <span>Cost</span>
              <span data-testid="card-cost">{cost.text}</span>
            </p>
            {cost.percent === null ? null : <Meter percent={cost.percent} tone={budgetTone(r.costMicros, figures.limitMicros)} label={`Cost in ${monthLabel(figures.month)}: ${cost.text}`} />}
          </div>
        </>
      ) : (
        <p className="uc-card__none" data-testid="card-no-figures">
          No figures recorded.
        </p>
      )}
      {estimate ? (
        <p className="uc-card__estimate acp-small" data-testid="card-aws-estimate" title={AWS_ESTIMATE_SHORT}>
          <span className="acp-muted">Estimated cost at AWS{awsCost?.simulated ? ' (simulated)' : ''}, list prices:</span> {estimateText(estimate)}
        </p>
      ) : null}
    </div>
  );
}

export interface UseCaseCardProps {
  useCase: UseCaseSummary;
  /** The business unit's name, as the workspace calls it. */
  unit: string;
  variant?: 'full' | 'mini';
  /** What it is for. The full card shows all of it; the small card clips it to a few lines. */
  purpose?: string;
  /** Last month's figures. `undefined` while they load or where they cannot be read: the section is left out. */
  figures?: CardFigures;
  currency: string;
  /** What needs someone's attention, as short labels. */
  attention?: string[];
  /** Extra content at the end of the body (the full card only). */
  children?: ReactNode;
}

export function UseCaseCard({ useCase: u, unit, variant = 'mini', purpose = u.purpose, figures, currency, attention = [], children }: UseCaseCardProps) {
  const mini = variant === 'mini';
  const owner = u.ownerName ?? u.ownerEmail;
  const approval = approvalLine(u);
  const flags = [...attention, ...(overBudget(figures) ? ['Over the monthly limit'] : [])];
  return (
    <article className={`uc-card uc-card--${variant}`} data-testid={mini ? 'use-case-card' : 'use-case-card-full'} data-use-case={u.useCaseId} aria-label={`${u.name}: use-case card`}>
      <div className={`uc-card__top${TOP[u.state] ?? ''}`}>
        <p className="uc-card__meta">
          <span className="uc-card__label">Use-case card</span>
          <Badge tone={STATE_TONE[u.state]}>
            <span data-testid={mini ? undefined : 'use-case-state'}>{STATE_LABEL[u.state]}</span>
          </Badge>
        </p>
        {mini ? (
          <h2 className="uc-card__name">
            <Link to={`/use-cases/${encodeURIComponent(u.useCaseId)}`} data-testid={`use-case-${u.useCaseId}`}>
              {u.name}
            </Link>
          </h2>
        ) : (
          <h1 className="uc-card__name" data-testid="use-case-name">
            {u.name}
          </h1>
        )}
        <p className="uc-card__sub">
          {unit} · {USE_CASE_TYPE_LABELS[u.type]}
        </p>
        <ul className="uc-card__people" aria-label="Who answers for it">
          <Person name={owner ?? 'No owner yet'} role="Owner" tone="sky" missing={!owner} title={u.ownerEmail} />
          <Person name={u.provider} role={u.product ? `Supplier · ${u.product}` : 'Supplier'} tone="violet" title={u.product ? `${u.provider} · ${u.product}` : u.provider} />
        </ul>
      </div>
      <div className="uc-card__body">
        <div>
          <p className="uc-card__h">What it is for</p>
          <p className={`uc-card__purpose${purpose ? '' : ' uc-card__none'}`}>{purpose || 'Not written down yet.'}</p>
        </div>
        <dl className="uc-card__rows">
          <div>
            <dt>Risk</dt>
            <dd>
              <Badge tone={RISK_TONE[u.risk]}>{RISK_LABEL[u.risk]}</Badge>
            </dd>
          </div>
          <div>
            <dt>Information</dt>
            <dd>{u.dataCategories.length ? u.dataCategories.map((d) => <span key={d} className="uc-card__tag">{DATA_LABEL[d]}</span>) : <span className="uc-card__none">None recorded</span>}</dd>
          </div>
          <div>
            <dt>Approved by</dt>
            <dd>
              <Badge tone={approval.tone}>
                <span className="uc-card__plain">{approval.text}</span>
              </Badge>
            </dd>
          </div>
          <div>
            <dt>Coverage</dt>
            <dd>
              <Badge tone={u.awsAgent?.simulated ? 'neutral' : COVERAGE_TONE[u.coverage]} title={coverageHelp(u)}>
                <span data-testid={mini ? undefined : 'use-case-coverage'}>{coverageLabel(u)}</span>
              </Badge>
            </dd>
          </div>
        </dl>
        {flags.length ? (
          <ul className="uc-card__flags" aria-label="Needs attention" data-testid="card-attention">
            {flags.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        ) : null}
        {children}
      </div>
      {figures ? <Figures figures={figures} currency={currency} simulated={Boolean(u.awsAgent?.simulated)} awsCost={u.awsAgent?.cost} /> : null}
    </article>
  );
}
