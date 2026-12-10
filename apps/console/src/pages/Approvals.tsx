// SPDX-License-Identifier: Apache-2.0
// Approvals: requests waiting for this person first, then everyone else's, then what has been decided.
import type { ApprovalRecord } from '@acp/contracts';
import { EmptyState, Spinner, useAsync } from '@acp/ui';
import { api } from '../api';
import { ApprovalCard, waitingForMe } from '../components/ApprovalCard';
import { usePeople } from '../components/lookups';
import { LoadProblem } from '../errors';
import { useSession } from '../session';

/** Splits requests into the three groups the page shows, newest first within each. */
export function groupApprovals(all: ApprovalRecord[], me: { userId: string; roles: readonly string[]; canDecide: boolean }) {
  const mine: ApprovalRecord[] = [];
  const others: ApprovalRecord[] = [];
  const decided: ApprovalRecord[] = [];
  for (const a of [...all].sort((x, y) => y.requestedAt.localeCompare(x.requestedAt))) {
    if (a.state !== 'pending') decided.push(a);
    else if (waitingForMe(a, me.roles, me.canDecide)) mine.push(a);
    else others.push(a);
  }
  return { mine, others, decided };
}

export function ApprovalsPage() {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.data<ApprovalRecord[]>('/api/v1/approvals'), []);
  const { personName } = usePeople();
  const g = groupApprovals(data ?? [], { userId: s.me.userId, roles: s.workspace.roles, canDecide: s.can('approvals.decide') });
  const list = (items: ApprovalRecord[]) => (
    <div className="acp-stack">
      {items.map((a) => (
        <ApprovalCard key={a.approvalId} approval={a} personName={personName} onChanged={reload} />
      ))}
    </div>
  );
  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Approvals</h1>
          <p className="acp-muted">Who has to sign off a use case is worked out from its risk, the information it handles and your rules.</p>
        </div>
      </div>
      {loading && !data ? <Spinner label="Loading approvals" /> : null}
      {error ? <LoadProblem error={error} onRetry={reload} /> : null}
      {data ? (
        <div className="acp-stack">
          <section aria-labelledby="ap-mine" data-testid="approvals-mine">
            <h2 id="ap-mine">
              Waiting for you <span className="count-pill">{g.mine.length}</span>
            </h2>
            {g.mine.length ? list(g.mine) : <EmptyState title="Nothing is waiting for you">{s.can('approvals.decide') ? 'Requests that need your sign-off appear here.' : 'Your role does not sign off requests. You can follow the ones below.'}</EmptyState>}
          </section>
          {g.others.length ? (
            <section aria-labelledby="ap-others" data-testid="approvals-others">
              <h2 id="ap-others">
                Waiting for others <span className="count-pill">{g.others.length}</span>
              </h2>
              {list(g.others)}
            </section>
          ) : null}
          {g.decided.length ? (
            <section aria-labelledby="ap-decided" data-testid="approvals-decided">
              <h2 id="ap-decided">Decided</h2>
              {list(g.decided.slice(0, 30))}
              {g.decided.length > 30 ? <p className="acp-muted acp-small">Showing the 30 most recent. Older decisions are in each use case’s own page.</p> : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
