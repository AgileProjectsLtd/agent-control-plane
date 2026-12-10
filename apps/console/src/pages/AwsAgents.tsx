// SPDX-License-Identifier: Apache-2.0
// AWS agents: the AI agents the installation found in its own AWS account (Amazon Bedrock agents and AgentCore
// runtimes), and whether each is in your list. Only what AWS lists is shown, and only for AWS: other AI the
// organisation uses is not found this way. Nothing on this page runs an agent.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AWS_AGENT_KIND_LABELS, type AwsAgentView, type AwsAgentsView, type UseCaseDetail } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Icon, Spinner, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { AWS_ESTIMATE_MEANS, AwsCostSummary } from '../components/AwsCost';
import { useAllUseCases, usePeople } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { dateTime } from '../format';
import { useSession } from '../session';
import { STATE_LABEL, STATE_TONE, SWITCHED_OFF_MEANS } from '../words';

/** What this installation may do with the agents it finds, in a sentence. */
export function connectionSummary(v: Pick<AwsAgentsView, 'mode' | 'regions' | 'switchTag'>): string {
  if (v.mode === 'off') return 'This installation has no connection to AWS agents.';
  const where = v.regions.length ? v.regions.join(', ') : 'no region';
  if (v.mode === 'read-only') return `Looks in ${where}. It reads which agents exist and how often they are used, and estimates what that use costs at AWS’s list prices. It has no permission to switch one off.`;
  return `Looks in ${where}. It reads which agents exist and how often they are used, estimates what that use costs at AWS’s list prices, and switches ${v.switchTag ? `those tagged ${v.switchTag.key}=${v.switchTag.value}` : 'them'} off and on when a linked use case is paused, resumed or retired.`;
}

/** When AWS was last looked at, by whom, and whether all of it could be read. */
export function lastCheckSummary(check: AwsAgentsView['lastCheck'], personName: (userId: string | undefined) => string): string {
  if (!check) return 'AWS has not been looked at yet.';
  const by = check.by === 'aws-connection' ? 'the daily check' : personName(check.by);
  return `Last looked at ${dateTime(check.at)} by ${by}.`;
}

const kindOf = (e: { kind: string }): string => (e.kind === 'usage' ? 'Usage' : e.kind === 'cost' ? 'Estimated cost' : (AWS_AGENT_KIND_LABELS[e.kind as keyof typeof AWS_AGENT_KIND_LABELS] ?? e.kind));

export function AwsAgentsPage() {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.data<AwsAgentsView>('/api/v1/aws-agents'), []);
  const { useCases, reload: reloadUseCases } = useAllUseCases();
  const { personName } = usePeople();
  const [fresh, setFresh] = useState<AwsAgentsView>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const [said, setSaid] = useState<string>();
  const [linking, setLinking] = useState<AwsAgentView>();
  const [chosen, setChosen] = useState('');
  const view = fresh ?? data;
  const canManage = s.can('agents.manage');
  const canAdd = canManage && s.canEverywhere('usecases.write');

  const refresh = async () => {
    setBusy(true);
    setProblem(undefined);
    setSaid(undefined);
    try {
      const r = await api.post<AwsAgentsView>('/api/v1/aws-agents/refresh');
      setFresh(r.data);
      setSaid(r.data.lastCheck?.complete === false ? 'Looked at AWS, but part of it could not be read. See below.' : `Looked at AWS: ${r.data.counts.found} agent${r.data.counts.found === 1 ? '' : 's'} found.`);
      reloadUseCases();
    } catch (e) {
      setProblem(e);
    } finally {
      setBusy(false);
    }
  };
  const closeLink = () => {
    setLinking(undefined);
    setChosen('');
  };
  const link = async () => {
    if (!linking || !chosen) return;
    setBusy(true);
    setProblem(undefined);
    setSaid(undefined);
    try {
      const r = await api.put<UseCaseDetail>(`/api/v1/use-cases/${encodeURIComponent(chosen)}/aws-agent`, { agentKey: linking.agentKey });
      setSaid(`“${linking.name}” is now linked to “${r.data.name}”.`);
      closeLink();
      setFresh(undefined);
      reload();
      reloadUseCases();
    } catch (e) {
      closeLink();
      setProblem(e);
    } finally {
      setBusy(false);
    }
  };
  // An entry can hold one link, and a retired entry takes none.
  const linkable = useCases.filter((u) => u.state !== 'retired' && !u.awsAgent).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div data-testid="aws-agents-page">
      <div className="page-head">
        <div>
          <h1>
            AWS agents {view && view.mode !== 'off' ? <span className="count-pill" data-testid="aws-agent-count">{view.counts.found}</span> : null}
          </h1>
          <p className="acp-muted">Amazon Bedrock agents and AgentCore runtimes found in your AWS account.</p>
        </div>
        {view && view.mode !== 'off' && canManage ? (
          <Button variant="primary" disabled={busy} onClick={() => void refresh()} data-testid="aws-refresh">
            <Icon name="reset" size={16} />
            Refresh now
          </Button>
        ) : null}
      </div>
      {loading && !view ? <Spinner label="Loading" /> : null}
      {error && !view ? <LoadProblem error={error} onRetry={reload} /> : null}
      <Problem error={problem} />
      {said ? (
        <Alert tone="info" role="status">
          <p data-testid="aws-said">{said}</p>
        </Alert>
      ) : null}
      {view?.mode === 'off' ? (
        <EmptyState title="Not connected to AWS agents">
          <span data-testid="aws-off">
            This installation was set up without permission to look at AI agents in its AWS account, so every use case stays “Declared” and pausing one is a record only. Your AWS administrator can turn the connection on by upgrading with <code>--agent-control full</code> or <code>--agent-control read-only</code>.
          </span>
        </EmptyState>
      ) : null}
      {view && view.mode !== 'off' ? (
        <div className="acp-stack">
          {view.simulated ? (
            <p data-testid="aws-simulated">
              <Badge tone="warn">Simulated</Badge>
            </p>
          ) : null}
          <section className="acp-card" aria-label="The connection">
            <p data-testid="aws-connection" data-mode={view.mode}>
              {connectionSummary(view)}
            </p>
            <p className="acp-muted" data-testid="aws-last-check">
              {lastCheckSummary(view.lastCheck, personName)} It is looked at once a day{canManage ? ', and whenever you choose Refresh now' : ''}.
            </p>
            {view.mode === 'full' ? <p className="acp-muted acp-small">{SWITCHED_OFF_MEANS}</p> : null}
            {view.lastCheck && !view.lastCheck.complete ? (
              <Alert tone="warn" role="status">
                <p>
                  <strong>The last look was incomplete.</strong> Agents may be missing from this list.
                </p>
                <ul data-testid="aws-check-errors">
                  {view.lastCheck.errors.map((e) => (
                    <li key={`${e.region}/${e.kind}`}>
                      {kindOf(e)} in {e.region}: {e.message}
                    </li>
                  ))}
                </ul>
              </Alert>
            ) : null}
          </section>
          {view.counts.unregistered > 0 ? (
            <Alert tone="warn" role="status">
              <p data-testid="aws-unregistered">
                {view.counts.unregistered === 1 ? '1 agent is running in the AWS account and is not in your list.' : `${view.counts.unregistered} agents are running in the AWS account and are not in your list.`} Nobody has said who owns {view.counts.unregistered === 1 ? 'it' : 'them'}, what {view.counts.unregistered === 1 ? 'it is' : 'they are'} for or how risky {view.counts.unregistered === 1 ? 'it is' : 'they are'}.
              </p>
            </Alert>
          ) : null}
          {view.counts.problems > 0 ? (
            <Alert tone="danger" role="status">
              <p data-testid="aws-problems">
                {view.counts.problems === 1 ? '1 use case does' : `${view.counts.problems} use cases do`} not match what AWS reports. Open {view.counts.problems === 1 ? 'it' : 'each one'} from the list below to see what happened and try again.
              </p>
            </Alert>
          ) : null}
          <Table
            caption="Agents found in the AWS account"
            empty={<EmptyState title={view.lastCheck ? 'No agents found' : 'Not looked at yet'}>{view.lastCheck ? 'AWS lists no Bedrock agents or AgentCore runtimes in the regions this installation looks in.' : canManage ? 'Choose Refresh now to look at the AWS account.' : 'The IT lead or an administrator can look at the AWS account from this page.'}</EmptyState>}
            columns={[
              {
                key: 'name',
                header: 'Agent',
                sortValue: (a: AwsAgentView) => a.name,
                render: (a: AwsAgentView) => (
                  <span className="cell-wide" data-testid={`aws-agent-${a.agentKey}`}>
                    <strong>{a.name}</strong>
                    <span className="acp-muted acp-small cell-sub">{a.resourceId}</span>
                  </span>
                ),
              },
              { key: 'kind', header: 'Kind', sortValue: (a: AwsAgentView) => a.kind, render: (a: AwsAgentView) => AWS_AGENT_KIND_LABELS[a.kind] },
              { key: 'region', header: 'Region', sortValue: (a: AwsAgentView) => a.region, render: (a: AwsAgentView) => <span className="nowrap">{a.region}</span> },
              { key: 'status', header: 'State at AWS', render: (a: AwsAgentView) => (a.present ? a.status : <Badge tone="warn">No longer listed by AWS</Badge>) },
              { key: 'cost', header: 'Estimated cost at AWS', render: (a: AwsAgentView) => <AwsCostSummary cost={a.cost} testId={`aws-cost-${a.agentKey}`} /> },
              { key: 'switch', header: 'Can be switched off here', render: (a: AwsAgentView) => (a.canSwitch ? 'Yes' : view.mode === 'read-only' ? 'No: read only' : 'No') },
              {
                key: 'register',
                header: 'In your list',
                sortValue: (a: AwsAgentView) => (a.useCase ? `1${a.useCase.name}` : '0'),
                render: (a: AwsAgentView) =>
                  a.useCase ? (
                    <span>
                      <Link to={`/use-cases/${encodeURIComponent(a.useCase.useCaseId)}`} data-testid={`aws-linked-${a.agentKey}`}>
                        {a.useCase.name}
                      </Link>{' '}
                      <Badge tone={STATE_TONE[a.useCase.state]}>{STATE_LABEL[a.useCase.state]}</Badge>
                    </span>
                  ) : a.present ? (
                    <span className="acp-row">
                      <Badge tone="warn">Not in your list</Badge>
                      {canAdd ? (
                        <Link className="acp-btn" to={`/use-cases/new?awsAgent=${encodeURIComponent(a.agentKey)}`} data-testid={`aws-add-${a.agentKey}`}>
                          Add to your list
                        </Link>
                      ) : null}
                      {canManage ? (
                        <Button size="small" variant="ghost" disabled={busy} onClick={() => setLinking(a)} data-testid={`aws-link-${a.agentKey}`}>
                          Link to an entry
                        </Button>
                      ) : null}
                    </span>
                  ) : (
                    '—'
                  ),
              },
            ]}
            rows={view.agents}
            rowKey={(a) => a.agentKey}
          />
          {view.agents.length > 0 ? (
            <p className="acp-muted acp-small" data-testid="aws-cost-caveat">
              <strong>Estimated cost at AWS.</strong> {AWS_ESTIMATE_MEANS}
            </p>
          ) : null}
        </div>
      ) : null}
      <Dialog
        open={Boolean(linking)}
        title="Link to a use case already in your list"
        onClose={closeLink}
        actions={
          <>
            <Button onClick={closeLink}>Cancel</Button>
            <Button variant="primary" disabled={busy || !chosen} onClick={() => void link()} data-testid="aws-link-confirm">
              Link
            </Button>
          </>
        }
      >
        <p>
          Link <strong>{linking?.name}</strong> to the use case that describes it. Its usage is then read from AWS{linking?.canSwitch ? ', and pausing or retiring that use case switches this agent off at AWS' : ''}. Linking switches nothing by itself.
        </p>
        <Field label="Use case" htmlFor="aws-link-use-case" hint={linkable.length ? undefined : 'Every use case is retired or already linked. Add this agent to your list instead.'}>
          <select id="aws-link-use-case" className="acp-select" value={chosen} onChange={(e) => setChosen(e.target.value)} data-testid="aws-link-choice">
            <option value="">Choose a use case</option>
            {linkable.map((u) => (
              <option key={u.useCaseId} value={u.useCaseId}>
                {u.name} ({STATE_LABEL[u.state]})
              </option>
            ))}
          </select>
        </Field>
      </Dialog>
    </div>
  );
}
