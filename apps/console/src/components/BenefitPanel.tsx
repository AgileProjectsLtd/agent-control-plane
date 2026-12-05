// SPDX-License-Identifier: Apache-2.0
// Benefits: what a use case is worth. Owners enter a claim with their evidence; Finance validates it; only
// validated benefit counts in the figures.
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { BENEFIT_TYPES, type BenefitRecord, type BenefitType } from '@acp/contracts';
import { Badge, Button, Dialog, Field } from '@acp/ui';
import { api } from '../api';
import { Problem } from '../errors';
import { amountText, currencySymbol, day, money, toMicros } from '../format';
import { useSession } from '../session';
import { BENEFIT_LABEL, BENEFIT_STATE_LABEL, BENEFIT_STATE_TONE } from '../words';

/** Benefits counted in money when entered. The others are counted in their own unit unless Finance puts a value on them. */
const MONEY_TYPES: readonly BenefitType[] = ['realised_cost_saving', 'avoided_cost', 'revenue_uplift'];
export const isMoneyType = (t: BenefitType): boolean => MONEY_TYPES.includes(t);
const DEFAULT_UNIT: Partial<Record<BenefitType, string>> = { capacity_released: 'hours', working_capital: 'days', quality: 'points', risk: 'incidents avoided' };

export interface BenefitForm {
  type: BenefitType;
  periodStart: string;
  periodEnd: string;
  /** Money types: the total amount. */
  amount: string;
  /** Revenue: the share that is profit, 0-100. */
  margin: string;
  /** Other types: how much, and counted in what. */
  quantity: string;
  unit: string;
  evidence: string;
  assumptions: string;
}

export function emptyBenefit(type: BenefitType = 'realised_cost_saving', today: Date = new Date()): BenefitForm {
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  return { type, periodStart: start.toISOString().slice(0, 10), periodEnd: end.toISOString().slice(0, 10), amount: '', margin: '', quantity: '', unit: DEFAULT_UNIT[type] ?? '', evidence: '', assumptions: '' };
}

export function benefitFormFrom(b: BenefitRecord): BenefitForm {
  const moneyType = isMoneyType(b.type);
  return {
    type: b.type,
    periodStart: b.periodStart,
    periodEnd: b.periodEnd,
    amount: moneyType ? amountText(b.grossAmountMicros ?? b.amountMicros) : '',
    margin: b.marginPercent !== undefined ? String(b.marginPercent) : '',
    quantity: moneyType ? '' : String(b.quantity),
    unit: moneyType ? '' : b.unit,
    evidence: b.evidence,
    assumptions: b.assumptions,
  };
}

export type BenefitBody = { type: BenefitType; periodStart: string; periodEnd: string; quantity: number; unit: string; unitValueMicros: number | null; evidence: string; assumptions: string; attributionRef: string; marginPercent?: number; supersedes?: string };

/**
 * The request for a benefit entry, or what is wrong with it. A money benefit is sent as one item worth the whole
 * amount. `correcting` is the entry Finance sent back: the new one replaces it and keeps its reference.
 */
export function benefitBody(f: BenefitForm, opts: { reference: string; correcting?: Pick<BenefitRecord, 'benefitId' | 'attributionRef'> }): { body: BenefitBody } | { problem: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(f.periodEnd)) return { problem: 'Choose the dates the benefit covers.' };
  if (f.periodEnd < f.periodStart) return { problem: 'The end date is before the start date.' };
  if (f.evidence.trim().length < 3) return { problem: 'Say how you know: a report, a timesheet, an invoice.' };
  if (f.assumptions.trim().length < 3) return { problem: 'Say what you have assumed, even if it is “none”.' };
  const base = { type: f.type, periodStart: f.periodStart, periodEnd: f.periodEnd, evidence: f.evidence.trim(), assumptions: f.assumptions.trim(), attributionRef: opts.correcting?.attributionRef ?? opts.reference, ...(opts.correcting ? { supersedes: opts.correcting.benefitId } : {}) };
  if (isMoneyType(f.type)) {
    const amount = toMicros(f.amount);
    if (amount === null || amount === 0) return { problem: 'Type the amount, such as 12500.' };
    if (f.type !== 'revenue_uplift') return { body: { ...base, quantity: 1, unit: 'total', unitValueMicros: amount } };
    const margin = Number(f.margin);
    if (!f.margin.trim() || !Number.isInteger(margin) || margin < 0 || margin > 100) return { problem: 'Type the profit margin as a whole percentage from 0 to 100.' };
    return { body: { ...base, quantity: 1, unit: 'total', unitValueMicros: amount, marginPercent: margin } };
  }
  const quantity = Number(f.quantity.replace(/[,\s]/g, ''));
  if (!f.quantity.trim() || !Number.isFinite(quantity) || quantity < 0) return { problem: 'Type how much, as a number.' };
  if (!f.unit.trim() || f.unit.trim().length > 30) return { problem: 'Say what it is counted in, such as hours.' };
  return { body: { ...base, quantity, unit: f.unit.trim(), unitValueMicros: null } };
}

/** A reference the register asks for with each benefit entry; made here so nobody has to invent one. */
export const newReference = (useCaseId: string, now: Date = new Date(), random: () => number = Math.random): string =>
  `${useCaseId.slice(0, 60)}.${now.toISOString().slice(0, 10)}.${Math.floor(random() * 1e9).toString(36)}`;

export function benefitWorth(b: BenefitRecord, currency: string): string {
  const converted = b.validation?.convertedAmountMicros;
  if (b.amountMicros !== null) return money(b.amountMicros, currency);
  const counted = `${b.quantity.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${b.unit}`;
  return converted !== null && converted !== undefined ? `${counted} (valued at ${money(converted, currency)})` : counted;
}

export function BenefitEntryForm({ useCaseId, correcting, onSaved, onCancel }: { useCaseId: string; correcting?: BenefitRecord; onSaved: () => void; onCancel?: () => void }) {
  const s = useSession();
  const [f, setF] = useState<BenefitForm>(() => (correcting ? benefitFormFrom(correcting) : emptyBenefit()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const moneyType = isMoneyType(f.type);
  const sym = currencySymbol(s.currency).trim();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = benefitBody(f, { reference: newReference(useCaseId), correcting });
    if ('problem' in r) return setError(new Error(r.problem));
    setBusy(true);
    setError(undefined);
    try {
      await api.post(`/api/v1/use-cases/${encodeURIComponent(useCaseId)}/benefits`, r.body);
      if (!correcting) setF(emptyBenefit(f.type));
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="acp-card acp-stack" onSubmit={(e) => void submit(e)} data-testid="benefit-form">
      <h3>{correcting ? 'Correct this benefit and send it again' : 'Enter a benefit'}</h3>
      <p className="acp-muted">Say what the use case achieved and how you know. Finance reviews every entry; it counts in the figures only once they have validated it.</p>
      <div className="use-case-form__grid">
        <Field label="What kind of benefit?" htmlFor="ben-type">
          <select id="ben-type" className="acp-select" value={f.type} disabled={Boolean(correcting)} onChange={(e) => setF({ ...f, type: e.target.value as BenefitType, unit: DEFAULT_UNIT[e.target.value as BenefitType] ?? '' })}>
            {BENEFIT_TYPES.map((t) => (
              <option key={t} value={t}>
                {BENEFIT_LABEL[t]}
              </option>
            ))}
          </select>
        </Field>
        <div className="use-case-form__grid">
          <Field label="From" htmlFor="ben-from">
            <input id="ben-from" type="date" className="acp-input" value={f.periodStart} onChange={(e) => setF({ ...f, periodStart: e.target.value })} />
          </Field>
          <Field label="To" htmlFor="ben-to">
            <input id="ben-to" type="date" className="acp-input" value={f.periodEnd} onChange={(e) => setF({ ...f, periodEnd: e.target.value })} />
          </Field>
        </div>
      </div>
      {moneyType ? (
        <div className="use-case-form__grid">
          <Field label={`Amount (${sym})`} htmlFor="ben-amount" hint={f.type === 'revenue_uplift' ? 'The extra income, before costs.' : 'The total for the period.'}>
            <input id="ben-amount" className="acp-input" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          </Field>
          {f.type === 'revenue_uplift' ? (
            <Field label="Profit margin on that income (%)" htmlFor="ben-margin" hint="Only the profit counts as benefit, not the whole income.">
              <input id="ben-margin" className="acp-input" inputMode="numeric" value={f.margin} onChange={(e) => setF({ ...f, margin: e.target.value })} />
            </Field>
          ) : null}
        </div>
      ) : (
        <div className="use-case-form__grid">
          <Field label="How much?" htmlFor="ben-quantity">
            <input id="ben-quantity" className="acp-input" inputMode="decimal" value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} />
          </Field>
          <Field label="Counted in" htmlFor="ben-unit" hint="For example: hours. Finance can put a money value on it when they validate it.">
            <input id="ben-unit" className="acp-input" value={f.unit} maxLength={30} onChange={(e) => setF({ ...f, unit: e.target.value })} />
          </Field>
        </div>
      )}
      <Field label="How do you know?" htmlFor="ben-evidence" hint="The evidence: a report, timesheets, invoices, a before-and-after comparison.">
        <textarea id="ben-evidence" className="acp-input use-case-form__text" value={f.evidence} maxLength={4000} onChange={(e) => setF({ ...f, evidence: e.target.value })} />
      </Field>
      <Field label="What have you assumed?" htmlFor="ben-assumptions" hint="For example: an hour of a team member’s time is worth the standard rate.">
        <textarea id="ben-assumptions" className="acp-input use-case-form__text" value={f.assumptions} maxLength={4000} onChange={(e) => setF({ ...f, assumptions: e.target.value })} />
      </Field>
      <Problem error={error} />
      <div className="acp-row">
        <Button type="submit" variant="primary" disabled={busy} data-testid="save-benefit">
          {correcting ? 'Send the corrected entry' : 'Send to Finance'}
        </Button>
        {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
      </div>
    </form>
  );
}

type Decision = 'approve' | 'request_correction' | 'reject' | 'realise';
const DECISION_WORDS: Record<Decision, { title: string; button: string; comment: string; needed: boolean }> = {
  approve: { title: 'Validate this benefit', button: 'Validate', comment: 'Comment (optional)', needed: false },
  request_correction: { title: 'Send back for correction', button: 'Send back', comment: 'What needs correcting?', needed: true },
  reject: { title: 'Reject this benefit', button: 'Reject', comment: 'Why is it rejected?', needed: true },
  realise: { title: 'Mark as realised', button: 'Mark as realised', comment: 'Where it shows up (optional)', needed: false },
};

/** One benefit entry with what Finance, or its owner, can do next. */
export function BenefitRow({ benefit: b, useCaseName, personName, canCorrect, onChanged, onCorrect }: { benefit: BenefitRecord; useCaseName?: string; personName: (userId: string | undefined) => string; canCorrect?: boolean; onChanged: () => void; onCorrect?: (b: BenefitRecord) => void }) {
  const s = useSession();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [comment, setComment] = useState('');
  const [converted, setConverted] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const finance = s.can('benefits.validate');
  const words = decision ? DECISION_WORDS[decision] : undefined;
  const close = () => {
    setDecision(null);
    setComment('');
    setConverted('');
  };
  const confirm = async () => {
    if (!decision) return;
    const value = converted.trim() ? toMicros(converted) : undefined;
    if (value === null) return setError(new Error('The money value has to be an amount, such as 2400.'));
    setBusy(true);
    setError(undefined);
    try {
      const id = encodeURIComponent(b.benefitId);
      if (decision === 'realise') await api.post(`/api/v1/benefits/${id}/realise`, { comment: comment.trim() || undefined });
      else await api.post(`/api/v1/benefits/${id}/validate`, { decision, comment: comment.trim() || undefined, ...(decision === 'approve' && value !== undefined ? { convertedAmountMicros: value } : {}) });
      close();
      onChanged();
    } catch (e) {
      close();
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="acp-card benefit" data-testid={`benefit-${b.benefitId}`} data-state={b.state}>
      <div className="section-title">
        <div>
          <h3>
            {BENEFIT_LABEL[b.type]}: {benefitWorth(b, s.currency)}
          </h3>
          <p className="meta-line">
            {useCaseName ? (
              <span>
                <Link to={`/use-cases/${encodeURIComponent(b.useCaseId)}`}>{useCaseName}</Link>
              </span>
            ) : null}
            <span>
              {day(b.periodStart)} to {day(b.periodEnd)}
            </span>
            <span>
              Entered by {b.createdBy === s.me.userId ? 'you' : personName(b.createdBy)} on {day(b.createdAt)}
            </span>
          </p>
        </div>
        <Badge tone={BENEFIT_STATE_TONE[b.state]}>{BENEFIT_STATE_LABEL[b.state]}</Badge>
      </div>
      <dl className="facts">
        <div>
          <dt>How they know</dt>
          <dd>{b.evidence}</dd>
        </div>
        <div>
          <dt>What is assumed</dt>
          <dd>{b.assumptions}</dd>
        </div>
        {b.marginPercent !== undefined ? (
          <div>
            <dt>Income and margin</dt>
            <dd>
              {money(b.grossAmountMicros ?? null, s.currency)} at {b.marginPercent}% margin
            </dd>
          </div>
        ) : null}
        {b.validation ? (
          <div>
            <dt>Finance</dt>
            <dd>
              {b.validation.decision === 'approve' ? 'Validated' : b.validation.decision === 'reject' ? 'Rejected' : 'Sent back'} by {personName(b.validation.by)} on {day(b.validation.at)}
              {b.validation.comment ? ` — “${b.validation.comment}”` : ''}
            </dd>
          </div>
        ) : null}
        {b.realisation ? (
          <div>
            <dt>Realised</dt>
            <dd>
              Confirmed by {personName(b.realisation.by)} on {day(b.realisation.at)}
              {b.realisation.comment ? ` — “${b.realisation.comment}”` : ''}
            </dd>
          </div>
        ) : null}
      </dl>
      <Problem error={error} />
      <div className="acp-row">
        {finance && b.state === 'claimed' ? (
          <>
            <Button variant="primary" disabled={busy} onClick={() => setDecision('approve')} data-testid="validate-benefit">
              Validate
            </Button>
            <Button disabled={busy} onClick={() => setDecision('request_correction')} data-testid="return-benefit">
              Send back for correction
            </Button>
            <Button disabled={busy} onClick={() => setDecision('reject')} data-testid="reject-benefit">
              Reject
            </Button>
          </>
        ) : null}
        {finance && b.state === 'validated' ? (
          <Button variant="primary" disabled={busy} onClick={() => setDecision('realise')} data-testid="realise-benefit">
            Mark as realised
          </Button>
        ) : null}
        {canCorrect && onCorrect && (b.state === 'correction_requested' || b.state === 'rejected') ? (
          <Button onClick={() => onCorrect(b)} data-testid="correct-benefit">
            Correct and send again
          </Button>
        ) : null}
      </div>
      <Dialog
        open={decision !== null}
        title={words?.title ?? ''}
        onClose={close}
        actions={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant={decision === 'reject' ? 'danger' : 'primary'} disabled={busy || Boolean(words?.needed && comment.trim().length < 3)} onClick={() => void confirm()} data-testid="benefit-decision-confirm">
              {words?.button}
            </Button>
          </>
        }
      >
        <p>
          {BENEFIT_LABEL[b.type]}: {benefitWorth(b, s.currency)}.{' '}
          {decision === 'approve' ? 'Validating says Finance accepts the evidence. It then counts as validated benefit.' : decision === 'realise' ? 'Realised means the benefit has actually shown up, for example in the accounts.' : ''}
        </p>
        {decision === 'approve' && !isMoneyType(b.type) ? (
          <Field label={`Money value, if Finance puts one on it (${currencySymbol(s.currency).trim()}, optional)`} htmlFor={`ben-converted-${b.benefitId}`} hint="Leave empty to keep it counted in its own unit only.">
            <input id={`ben-converted-${b.benefitId}`} className="acp-input" inputMode="decimal" value={converted} onChange={(e) => setConverted(e.target.value)} />
          </Field>
        ) : null}
        <Field label={words?.comment ?? 'Comment'} htmlFor={`ben-comment-${b.benefitId}`}>
          <textarea id={`ben-comment-${b.benefitId}`} className="acp-input use-case-form__text" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} data-testid="benefit-decision-comment" />
        </Field>
      </Dialog>
    </article>
  );
}
