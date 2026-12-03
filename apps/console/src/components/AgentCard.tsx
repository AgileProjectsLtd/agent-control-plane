// SPDX-License-Identifier: Apache-2.0
// The Agent Card: who owns the agent first, then what it is for and what it may use, then what it
// delivers. The full card heads the agent page; the mini card is the registry grid tile.
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AgentSummary, MetricValue, Permission } from '@acp/contracts';
import { Avatar, Badge, Chip, Icon, Meter, StatusPill, dataRefresh, type Tone } from '@acp/ui';
import { api } from '../api';
import { CONTROL, IAM_STATUS } from '../agentText';
import { headline, metric, title } from '../format';
import { useSession } from '../session';

export interface AgentStats {
  runs?: MetricValue;
  evaluations?: MetricValue;
  value?: MetricValue;
  spend?: MetricValue;
  budget?: MetricValue;
}
export type AgentStatsMap = ReadonlyMap<string, AgentStats>;

const STAT_METRICS: Record<keyof AgentStats, string> = {
  runs: 'run_count',
  evaluations: 'functional_success_rate',
  value: 'verified_gross_benefit_usd',
  spend: 'model_cost_usd',
  budget: 'budget_utilisation',
};
const DASHBOARD_PERMS: Permission[] = ['dashboards.ceo', 'dashboards.cfo', 'dashboards.cto', 'dashboards.compliance'];
const STATS_REFRESH_MS = 30_000;

/**
 * Month-to-date production figures per agent, from the metric drill-down API. Returns `null` when the
 * viewer has no dashboard permission or the figures cannot be loaded: cards then leave the section out.
 */
export function useAgentStats(): AgentStatsMap | null {
  const s = useSession();
  const allowed = s.canAny(...DASHBOARD_PERMS);
  const [stats, setStats] = useState<AgentStatsMap | null>(null);
  useEffect(() => {
    if (!allowed) return;
    let alive = true;
    let last = 0;
    const load = async () => {
      last = Date.now();
      try {
        const keys = Object.keys(STAT_METRICS) as Array<keyof AgentStats>;
        const all = await Promise.all(
          keys.map((k) => api.data<{ series: Array<{ key: string; values: MetricValue[] }> }>(`/api/v1/metrics/${STAT_METRICS[k]}?groupBy=agent&preset=month_to_date`)),
        );
        const map = new Map<string, AgentStats>();
        all.forEach((r, i) => {
          for (const row of r.series) map.set(row.key, { ...map.get(row.key), [keys[i]!]: row.values[0] });
        });
        if (alive) setStats(map);
      } catch {
        // Performance figures are an enhancement: the card stays complete without them.
      }
    };
    void load();
    const unsubscribe = dataRefresh.subscribe(() => {
      if (Date.now() - last >= STATS_REFRESH_MS) void load();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [allowed]);
  return allowed ? stats : null;
}

/** Display name for an owner id: "lena.brandt" reads as "Lena Brandt"; opaque ids are shown as they are. */
export function personName(userId: string): string {
  const local = userId.split('@')[0] ?? userId;
  if (!/^[a-z]+([._-][a-z]+)+$/i.test(local)) return userId;
  const cap = (w: string) => w.split('-').map((p) => (p ? p[0]!.toUpperCase() + p.slice(1) : p)).join('-');
  return local.split(/[._]+/).map(cap).join(' ');
}

const RISK_TONE: Record<string, Tone> = { low: 'ok', medium: 'warn', high: 'danger', critical: 'danger' };
const TOP_VARIANT: Record<string, string> = { suspended: ' agent-card__top--suspended', draft: ' agent-card__top--draft', retired: ' agent-card__top--retired' };

/**
 * How the agent is controlled, and whether that has been checked: "IAM managed by ACP" with the state of its
 * role, or "Registered only". The shield is filled only for a managed agent, so the two read apart at a glance.
 */
export function ControlValue({ agent: a }: { agent: Pick<AgentSummary, 'accessProfile' | 'coverage'> }) {
  const control = CONTROL[a.accessProfile];
  const status = IAM_STATUS[a.coverage.iam ?? (control.managed ? 'unverified' : 'not_managed')];
  return (
    <span className={`control control--${control.managed ? 'managed' : 'registered'}`} data-testid="agent-control" data-control={control.managed ? 'managed' : 'registered'} title={control.summary}>
      <Icon name={control.managed ? 'shield' : 'eye'} size={15} />
      <span>
        <span className="control__type">{control.short}</span>
        <span className={`control__status control__status--${status.tone}`}>{status.text}</span>
      </span>
    </span>
  );
}

function Owner({ userId, role, tone }: { userId: string | undefined; role: string; tone: 'sky' | 'violet' }) {
  const name = userId ? personName(userId) : 'Not assigned';
  return (
    <li>
      <Avatar name={userId ? name : '?'} tone={tone} />
      <span className="agent-card__owner">
        <span className="agent-card__owner-name" title={userId}>
          {name}
        </span>
        <span className="agent-card__owner-role">{role}</span>
      </span>
    </li>
  );
}

function Performance({ stats, mini }: { stats: AgentStats | undefined; mini: boolean }) {
  const used = stats?.budget?.value;
  const percent = used === null || used === undefined ? null : Math.round(used);
  const value = stats?.value?.value;
  return (
    <div className="agent-card__perf">
      <p className="agent-card__h">This month</p>
      <dl className="agent-card__stats">
        <div>
          <dt>Runs</dt>
          <dd>{headline(stats?.runs)}</dd>
        </div>
        <div>
          <dt>{mini ? 'Evaluations' : 'Evaluations passed'}</dt>
          <dd className={stats?.evaluations?.value === null || stats?.evaluations?.value === undefined ? 'na' : undefined}>{metric(stats?.evaluations)}</dd>
        </div>
        <div>
          <dt>Validated value</dt>
          <dd className={value === null || value === undefined ? 'na' : value > 0 ? 'good' : undefined}>{headline(stats?.value)}</dd>
        </div>
      </dl>
      <div className="agent-card__budget">
        <p>
          <span>Model spend</span>
          <span>
            <strong>{metric(stats?.spend)}</strong>
            {percent === null ? '' : ` · ${percent}% of budget`}
          </span>
        </p>
        {percent === null ? null : <Meter percent={percent} tone={percent >= 100 ? 'danger' : percent >= 80 ? 'warn' : 'neutral'} label={`${percent}% of the monthly budget used`} />}
      </div>
    </div>
  );
}

export interface AgentCardProps {
  agent: AgentSummary;
  /** Month-to-date figures; `null` hides the performance section (no permission), `undefined` shows N/A. */
  stats: AgentStats | null | undefined;
  variant?: 'full' | 'mini';
  purpose?: string;
  /** Tool ids that need human approval before they act, when the viewer can see the tool catalogue. */
  approvalTools?: ReadonlySet<string>;
  /** Extra lines under the identity (for example a suspension reason). */
  note?: ReactNode;
  /** Buttons shown on the card header (suspend, resume, retire). */
  actions?: ReactNode;
  /** Secondary actions and facts at the end of the body. */
  footer?: ReactNode;
}

export function AgentCard({ agent: a, stats, variant = 'mini', purpose, approvalTools, note, actions, footer }: AgentCardProps) {
  const mini = variant === 'mini';
  const sub = [title(a.businessUnitId), a.activeVersion ? `Release ${a.activeVersion}` : 'No active release'].join(' · ');
  return (
    <article className={`agent-card agent-card--${variant}`} data-testid={mini ? 'agent-card' : 'agent-card-full'} aria-label={mini ? `${a.name} Agent Card` : 'Agent Card'}>
      <div className={`agent-card__top${TOP_VARIANT[a.state] ?? ''}`}>
        <p className="agent-card__meta">
          <span className="agent-card__label">Agent Card</span>
          <span data-testid="agent-status">
            <StatusPill status={a.state} />
          </span>
        </p>
        {mini ? (
          <h2 className="agent-card__name">
            <Link to={`/agents/${encodeURIComponent(a.agentId)}`}>{a.name}</Link>
          </h2>
        ) : (
          <h1 className="agent-card__name">{a.name}</h1>
        )}
        <p className="agent-card__sub">{sub}</p>
        <ul className="agent-card__owners" aria-label="Owners">
          <Owner userId={a.businessOwnerUserId} role="Business owner" tone="sky" />
          <Owner userId={a.technicalOwnerUserId} role="Technical owner" tone="violet" />
        </ul>
        {note}
        {actions ? <div className="agent-card__actions">{actions}</div> : null}
      </div>
      <div className="agent-card__body">
        {purpose ? (
          <div>
            <p className="agent-card__h">Purpose</p>
            <p className="agent-card__purpose">{purpose}</p>
          </div>
        ) : null}
        <dl className="agent-card__rows">
          <div>
            <dt>Risk</dt>
            <dd>
              <Badge tone={RISK_TONE[a.risk] ?? 'neutral'}>{a.risk}</Badge>
            </dd>
          </div>
          <div>
            <dt>Control</dt>
            <dd>
              <ControlValue agent={a} />
            </dd>
          </div>
          <div>
            <dt>Coverage</dt>
            <dd>
              <StatusPill status={a.coverage.overall} />
            </dd>
          </div>
          {mini ? (
            <div>
              <dt>Uses</dt>
              <dd className="acp-small">
                {a.modelRefs.length} model{a.modelRefs.length === 1 ? '' : 's'} · {a.toolRefs.length} tool{a.toolRefs.length === 1 ? '' : 's'}
              </dd>
            </div>
          ) : (
            <>
              <div>
                <dt>Models</dt>
                <dd>{a.modelRefs.length ? a.modelRefs.map((m) => <Chip key={m}>{m}</Chip>) : '—'}</dd>
              </div>
              <div>
                <dt>Tools</dt>
                <dd>
                  {a.toolRefs.length
                    ? a.toolRefs.map((t) =>
                        approvalTools?.has(t) ? (
                          <Chip key={t} tone="warn">
                            <Icon name="approve" size={14} />
                            {t} · needs approval
                          </Chip>
                        ) : (
                          <Chip key={t}>{t}</Chip>
                        ),
                      )
                    : '—'}
                </dd>
              </div>
            </>
          )}
        </dl>
        {footer}
      </div>
      {stats === null ? null : <Performance stats={stats} mini={mini} />}
    </article>
  );
}
