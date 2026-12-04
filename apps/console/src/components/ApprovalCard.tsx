// SPDX-License-Identifier: Apache-2.0
// One approval request: who asked, who has to sign, and the buttons to sign off, reject or withdraw.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ApprovalRecord } from '@acp/contracts';
import { Badge, Button, Dialog, Field, Icon } from '@acp/ui';
import { api } from '../api';
import { Problem } from '../errors';
import { day } from '../format';
import { useSession } from '../session';
import { REQUEST_STATE_LABEL, REQUEST_STATE_TONE, roleLabel, ruleLabel } from '../words';

/** True when this person holds a role whose sign-off the request is still waiting for. */
export function waitingForMe(a: Pick<ApprovalRecord, 'state' | 'signoffs'>, roles: readonly string[], canDecide: boolean): boolean {
  return canDecide && a.state === 'pending' && a.signoffs.some((x) => !x.decision && roles.includes(x.role));
}

export const requestTitle = (a: Pick<ApprovalRecord, 'kind' | 'ruleId'>): string => (a.kind === 'exception' ? `Exception to the rule “${ruleLabel(a.ruleId)}”` : 'Approval to use');

export function ApprovalCard({ approval: a, personName, onChanged, showUseCase = true }: { approval: ApprovalRecord; personName: (userId: string | undefined) => string; onChanged: () => void; showUseCase?: boolean }) {
  const s = useSession();
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const mine = a.requestedBy === s.me.userId;
  const canSign = waitingForMe(a, s.workspace.roles, s.can('approvals.decide'));
  const close = () => {
    setDialog(null);
    setComment('');
  };
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      close();
      onChanged();
    } catch (e) {
      close();
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const id = encodeURIComponent(a.approvalId);
  return (
    <article className="acp-card approval" data-testid={`approval-${a.useCaseId}`} data-state={a.state} aria-label={`${requestTitle(a)}: ${a.useCaseName}`}>
      <div className="section-title">
        <div>
          <h3>{showUseCase ? <Link to={`/use-cases/${encodeURIComponent(a.useCaseId)}`}>{a.useCaseName}</Link> : requestTitle(a)}</h3>
          <p className="meta-line">
            {showUseCase ? <span>{requestTitle(a)}</span> : null}
            <span>
              Asked for by {mine ? 'you' : personName(a.requestedBy)} on {day(a.requestedAt)}
            </span>
          </p>
        </div>
        <Badge tone={REQUEST_STATE_TONE[a.state]}>{REQUEST_STATE_LABEL[a.state]}</Badge>
      </div>
      {a.comment ? <p className="approval__comment">“{a.comment}”</p> : null}
      <ul className="signoffs" aria-label="Sign-offs needed">
        {a.signoffs.map((x) => (
          <li key={x.role} data-testid={`signoff-${x.role}`} data-decision={x.decision ?? 'waiting'}>
            <Icon name={x.decision === 'approve' ? 'check' : x.decision === 'reject' ? 'x' : 'clock'} size={15} />
            <span>
              <strong>{roleLabel(x.role)}</strong>{' '}
              {x.decision === 'approve' ? `signed off by ${personName(x.by)} on ${day(x.at)}` : x.decision === 'reject' ? `rejected by ${personName(x.by)} on ${day(x.at)}` : a.state === 'pending' ? 'has not signed yet' : 'did not sign'}
              {x.comment ? <span className="acp-muted"> — “{x.comment}”</span> : null}
            </span>
          </li>
        ))}
      </ul>
      <Problem error={error} />
      {a.state === 'pending' && (canSign || mine) ? (
        <div className="acp-row approval__actions">
          {canSign ? (
            <>
              <Button variant="primary" disabled={busy} onClick={() => setDialog('approve')} data-testid="sign-off">
                <Icon name="check" size={16} />
                Sign off
              </Button>
              <Button disabled={busy} onClick={() => setDialog('reject')} data-testid="reject">
                Reject
              </Button>
            </>
          ) : null}
          {mine ? (
            <Button variant="ghost" disabled={busy} onClick={() => void run(() => api.post(`/api/v1/approvals/${id}/withdraw`))} data-testid="withdraw">
              Withdraw my request
            </Button>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={dialog !== null}
        title={dialog === 'reject' ? 'Reject this request' : 'Sign off this request'}
        onClose={close}
        actions={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant={dialog === 'reject' ? 'danger' : 'primary'}
              disabled={busy || (dialog === 'reject' && comment.trim().length < 3)}
              data-testid="decision-confirm"
              onClick={() => void run(() => api.post(`/api/v1/approvals/${id}/decide`, { decision: dialog, comment: comment.trim() || undefined }))}
            >
              {dialog === 'reject' ? 'Reject' : 'Sign off'}
            </Button>
          </>
        }
      >
        <p>
          {a.useCaseName}: {requestTitle(a).toLowerCase()}. {dialog === 'reject' ? 'One rejection rejects the whole request.' : 'You sign for every role you hold that this request is waiting for.'}
        </p>
        <Field label={dialog === 'reject' ? 'Why are you rejecting it?' : 'Comment (optional)'} htmlFor={`decision-comment-${a.approvalId}`} hint="Kept with the request and shown to the person who asked.">
          <textarea id={`decision-comment-${a.approvalId}`} className="acp-input use-case-form__text" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} data-testid="decision-comment" />
        </Field>
      </Dialog>
    </article>
  );
}
