// SPDX-License-Identifier: Apache-2.0
// Rules: each one a switch with a plain description. Some are applied by ACP (it blocks a step or
// asks a role to sign); others are policies people follow elsewhere, which ACP can only flag.
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { RuleSetting, RulesView } from '@acp/contracts';
import { Alert, Badge, Spinner, useAsync } from '@acp/ui';
import { api } from '../api';
import { LoadProblem, Problem } from '../errors';
import { useSession } from '../session';

export const APPLIED_BY: Record<RuleSetting['appliedBy'], { label: string; help: string }> = {
  register: { label: 'Applied by Agent Control Plane', help: 'When this is on, Agent Control Plane itself stops the step or asks the named role to sign.' },
  declared: { label: 'Declared policy', help: 'A policy your people follow outside Agent Control Plane. Entries that break it are flagged; Agent Control Plane cannot stop the use itself.' },
};

export function RulesPage() {
  const s = useSession();
  const { data, error, loading, reload } = useAsync(() => api.data<RulesView>('/api/v1/rules'), []);
  const [view, setView] = useState<RulesView>();
  const [busy, setBusy] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const [said, setSaid] = useState<string>();
  const canChange = s.can('rules.write');
  const { hash } = useLocation();
  useEffect(() => {
    if (data) setView(data);
  }, [data]);
  // A link from a blocked step lands on the rule that blocked it.
  useEffect(() => {
    if (!view || !hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' });
  }, [view, hash]);

  const flip = async (rule: RuleSetting) => {
    if (!view) return;
    setBusy(rule.id);
    setProblem(undefined);
    setSaid(undefined);
    try {
      const r = await api.put<RulesView>('/api/v1/rules', { rules: [{ id: rule.id, enabled: !rule.enabled }], expectedRevision: view.revision });
      setView(r.data);
      setSaid(`“${rule.label}” is now switched ${rule.enabled ? 'off' : 'on'}.`);
    } catch (e) {
      setProblem(e);
      reload();
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Rules</h1>
          <p className="acp-muted">{canChange ? 'Switch each rule on or off. A change applies straight away and is kept in the audit trail.' : 'The rules your organisation has chosen. The Compliance lead can switch them on or off.'}</p>
        </div>
      </div>
      {loading && !view ? <Spinner label="Loading rules" /> : null}
      {error && !view ? <LoadProblem error={error} onRetry={reload} /> : null}
      <Problem error={problem} />
      {said ? (
        <Alert tone="info" role="status">
          <p data-testid="rule-saved">{said}</p>
        </Alert>
      ) : null}
      {view ? (
        <ul className="rule-list">
          {view.rules.map((rule) => {
            const applied = APPLIED_BY[rule.appliedBy];
            const target = hash === `#rule-${rule.id}`;
            return (
              <li key={rule.id} id={`rule-${rule.id}`} className={`acp-card rule${target ? ' rule--target' : ''}`} data-testid={`rule-${rule.id}`} data-enabled={rule.enabled}>
                <div className="rule__text">
                  <h2 id={`rule-title-${rule.id}`}>{rule.label}</h2>
                  <p id={`rule-desc-${rule.id}`}>{rule.description}</p>
                  <p className="acp-small">
                    <Badge tone={rule.appliedBy === 'register' ? 'info' : 'neutral'} title={applied.help}>
                      {applied.label}
                    </Badge>{' '}
                    <span className="acp-muted">{applied.help}</span>
                  </p>
                </div>
                <div className="rule__switch">
                  {canChange ? (
                    <button
                      type="button"
                      role="switch"
                      className="switch"
                      aria-checked={rule.enabled}
                      aria-labelledby={`rule-title-${rule.id}`}
                      aria-describedby={`rule-desc-${rule.id}`}
                      disabled={busy !== undefined}
                      onClick={() => void flip(rule)}
                      data-testid={`rule-switch-${rule.id}`}
                    >
                      <span className="switch__track" aria-hidden="true">
                        <span className="switch__thumb" />
                      </span>
                      <span className="switch__state">{rule.enabled ? 'On' : 'Off'}</span>
                    </button>
                  ) : (
                    <Badge tone={rule.enabled ? 'ok' : 'neutral'}>{rule.enabled ? 'On' : 'Off'}</Badge>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
