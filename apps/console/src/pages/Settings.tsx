// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import { Alert, Badge, Button, ErrorState, Field, Spinner, Table, useAsync } from '@acp/ui';
import { api, download } from '../api';
import { dateTime } from '../format';
import { useSession } from '../session';

interface SetupState {
  steps: Array<{ id: string; completed: boolean; by?: string; at?: string }>;
  complete: boolean;
}
interface User {
  userId: string;
  email: string;
  enabled: boolean;
  status: string;
  groups: string[];
}
interface Health {
  ok: boolean;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}

const STEP_HELP: Record<string, string> = {
  'confirm-organisation': 'Review organisation.md: name, timezone and business units.',
  'review-baseline': 'Review the enterprise policy baseline (default deny).',
  'configure-model': 'Populate a verified Bedrock model ID, metadata and pricing, then run preflight.',
  'inference-mode': 'Confirm budgets, then switch deployment.md to live inference (or stay in demo).',
  'sandbox-example': 'Deploy the independent Invoice Review example stack and run it in sandbox.',
  'invite-users': 'Invite users and assign role groups (no self-registration).',
  'register-agent': 'Register your first actual agent.',
};

function SetupSection() {
  const { data, error, loading, reload } = useAsync(() => api.data<SetupState>('/api/v1/setup'), []);
  const [err, setErr] = useState<unknown>();
  if (loading && !data) return <Spinner />;
  if (error) return <ErrorState error={error} />;
  return (
    <section className="acp-card">
      <h2>Setup wizard {data!.complete ? <Badge tone="ok">complete</Badge> : <Badge tone="warn">in progress</Badge>}</h2>
      <ol>
        {data!.steps.map((s) => (
          <li key={s.id} style={{ marginBottom: 8 }}>
            <div className="acp-row">
              <strong>{s.id.replace(/-/g, ' ')}</strong>
              {s.completed ? <Badge tone="ok">done{s.by ? ` by ${s.by}` : ''}</Badge> : null}
              {!s.completed ? (
                <Button
                  size="small"
                  onClick={() =>
                    api
                      .post(`/api/v1/setup/steps/${s.id}`)
                      .then(reload)
                      .catch(setErr)
                  }
                >
                  Mark complete
                </Button>
              ) : null}
            </div>
            <div className="acp-small acp-muted">{STEP_HELP[s.id]}</div>
          </li>
        ))}
      </ol>
      {err ? <ErrorState error={err} /> : null}
    </section>
  );
}

function UsersSection() {
  const { data, error, loading, reload } = useAsync(() => api.data<User[]>('/api/v1/users'), []);
  const [email, setEmail] = useState('');
  const [groups, setGroups] = useState('acp-agent-owners');
  const [editing, setEditing] = useState<{ userId: string; groups: string }>();
  const [err, setErr] = useState<unknown>();
  const [msg, setMsg] = useState<string>();
  const invite = async () => {
    setErr(undefined);
    setMsg(undefined);
    try {
      await api.post('/api/v1/users', { email, groups: groups.split(',').map((g) => g.trim()).filter(Boolean) });
      setMsg(`Invitation sent to ${email}`);
      setEmail('');
      reload();
    } catch (e) {
      setErr(e);
    }
  };
  const saveGroups = async () => {
    if (!editing) return;
    setErr(undefined);
    try {
      await api.put(`/api/v1/users/${encodeURIComponent(editing.userId)}/groups`, { groups: editing.groups.split(',').map((g) => g.trim()).filter(Boolean) });
      setEditing(undefined);
      reload();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <section className="acp-card">
      <h2>Users</h2>
      <p className="acp-small acp-muted">Administrators invite users; there is no self-registration. The last administrator cannot be removed. Administrator access does not approve outbound actions or validate benefits.</p>
      {loading && !data ? <Spinner /> : null}
      {error ? <ErrorState error={error} /> : null}
      <Table
        rows={data ?? []}
        rowKey={(u) => u.userId}
        columns={[
          { key: 'u', header: 'User', render: (u) => <>{u.email}<div className="acp-small acp-muted">{u.userId}</div></> },
          { key: 's', header: 'Status', render: (u) => (u.enabled ? u.status : <Badge tone="danger">disabled</Badge>) },
          {
            key: 'g',
            header: 'Groups',
            render: (u) =>
              editing?.userId === u.userId ? (
                <div className="acp-row">
                  <input aria-label={`Groups for ${u.email}`} className="acp-input" value={editing.groups} onChange={(e) => setEditing({ ...editing, groups: e.target.value })} />
                  <Button size="small" variant="primary" onClick={saveGroups}>
                    Save
                  </Button>
                  <Button size="small" onClick={() => setEditing(undefined)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <div className="acp-row">
                  <span className="acp-small">{u.groups.join(', ') || '—'}</span>
                  <Button size="small" variant="ghost" onClick={() => setEditing({ userId: u.userId, groups: u.groups.join(', ') })}>
                    Edit
                  </Button>
                </div>
              ),
          },
        ]}
      />
      <div className="filters" style={{ marginTop: 12 }}>
        <Field label="Invite email" htmlFor="inv-email">
          <input id="inv-email" type="email" className="acp-input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Groups (comma separated)" htmlFor="inv-groups">
          <input id="inv-groups" className="acp-input" value={groups} onChange={(e) => setGroups(e.target.value)} />
        </Field>
        <div>
          <Button variant="primary" onClick={invite} disabled={!email}>
            Invite user
          </Button>
        </div>
      </div>
      {msg ? <Alert tone="ok">{msg}</Alert> : null}
      {err ? <ErrorState error={err} /> : null}
    </section>
  );
}

function HealthSection() {
  const { data, error, loading, reload } = useAsync(() => api.data<Health>('/api/v1/health'), []);
  return (
    <section className="acp-card">
      <div className="acp-row acp-row--between">
        <h2>Installation health {data ? data.ok ? <Badge tone="ok">healthy</Badge> : <Badge tone="warn">attention needed</Badge> : null}</h2>
        <Button size="small" onClick={reload}>
          Re-check
        </Button>
      </div>
      {loading && !data ? <Spinner /> : null}
      {error ? <ErrorState error={error} /> : null}
      <Table
        rows={data?.checks ?? []}
        rowKey={(c) => c.name}
        columns={[
          { key: 'n', header: 'Check', render: (c) => c.name },
          { key: 's', header: 'Status', render: (c) => (c.ok ? <Badge tone="ok">ok</Badge> : <Badge tone="warn">attention</Badge>) },
          { key: 'd', header: 'Detail', render: (c) => <span className="acp-small">{c.detail}</span> },
        ]}
      />
      <p className="acp-small acp-muted">Checked {dateTime(new Date().toISOString())}. Health checks never perform destructive fixes.</p>
    </section>
  );
}

export function SettingsPage() {
  const s = useSession();
  const [err, setErr] = useState<unknown>();
  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="acp-muted">Setup, identity administration and installation health.</p>
        </div>
        {s.can('config.read') ? <Button onClick={() => download('/api/v1/config-export', 'acp-config.md').catch(setErr)}>Export configuration (Markdown)</Button> : null}
      </div>
      {err ? <ErrorState error={err} /> : null}
      {s.can('setup.admin') ? <SetupSection /> : null}
      {s.can('users.admin') ? <UsersSection /> : null}
      {s.can('health.read') ? <HealthSection /> : null}
    </div>
  );
}
