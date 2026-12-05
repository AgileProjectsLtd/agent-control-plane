// SPDX-License-Identifier: Apache-2.0
// Where a signed-in person lands when they are not yet working in an organisation's workspace: their
// invitations, the workspaces they already belong to and, for whoever may set the organisation up, a short form.
// In an installation that is only the administrator named at install, and only until the organisation exists.
import { useState, type FormEvent } from 'react';
import { CURRENCIES, type Currency, type MeResponse, type WorkspaceSummary } from '@acp/contracts';
import { Alert, Button, Field } from '@acp/ui';
import { api } from '../api';
import { signOut } from '../auth';
import { Problem } from '../errors';
import { day } from '../format';
import { roleList } from '../words';

export const CURRENCY_LABEL: Record<Currency, string> = {
  USD: 'US dollars (USD)',
  AUD: 'Australian dollars (AUD)',
  NZD: 'New Zealand dollars (NZD)',
  GBP: 'Pounds sterling (GBP)',
  EUR: 'Euros (EUR)',
  CAD: 'Canadian dollars (CAD)',
};

export function WelcomePage({ me, onEnter, onChanged, notice }: { me: MeResponse; onEnter: (workspaceId: string) => void; onChanged: () => void; notice?: string }) {
  const canSetUp = me.canCreateWorkspace;
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<Currency>('USD');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const first = me.workspaces.length === 0;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError(new Error('Type the name of your organisation'));
    void run(async () => {
      const r = await api.post<WorkspaceSummary>('/api/v1/workspaces', { name: name.trim(), currency });
      onEnter(r.data.workspaceId);
    });
  };

  return (
    <main className="welcome" id="main" data-testid="welcome">
      <h1 className="brand-title">
        <img src="logo-mark.svg" alt="" width={44} height={44} /> {first ? 'Welcome' : 'Your organisations'}
      </h1>
      <p className="acp-muted">
        Signed in as <strong data-testid="welcome-user">{me.email ?? me.userId}</strong>.{' '}
        <button type="button" className="link-button" onClick={() => signOut()}>
          Sign out
        </button>
      </p>
      {notice ? (
        <Alert tone="warn" role="status">
          <p>{notice}</p>
        </Alert>
      ) : null}
      <Problem error={error} />

      {me.workspaces.length ? (
        <section className="acp-card" aria-labelledby="welcome-mine">
          <h2 id="welcome-mine">Choose an organisation</h2>
          <ul className="choice-list">
            {me.workspaces.map((w) => (
              <li key={w.workspaceId}>
                <span>
                  <strong>{w.name}</strong>
                  <span className="acp-muted acp-small"> {roleList(w.roles)}</span>
                </span>
                <Button variant="primary" disabled={busy} onClick={() => onEnter(w.workspaceId)} data-testid={`open-workspace-${w.name}`}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {me.invitations.length ? (
        <section className="acp-card" aria-labelledby="welcome-invitations" data-testid="waiting-invitations">
          <h2 id="welcome-invitations">Invitations waiting for you</h2>
          <ul className="choice-list">
            {me.invitations.map((i) => (
              <li key={i.invitationId}>
                <span>
                  <strong>{i.workspaceName}</strong>
                  <span className="acp-muted acp-small">
                    {' '}
                    as {roleList(i.roles)} · open until {day(i.expiresAt)}
                  </span>
                </span>
                <span className="acp-row">
                  <Button
                    variant="primary"
                    disabled={busy}
                    data-testid={`accept-${i.workspaceName}`}
                    onClick={() =>
                      run(async () => {
                        const r = await api.post<WorkspaceSummary>(`/api/v1/invitations/${encodeURIComponent(i.invitationId)}/accept`);
                        onEnter(r.data.workspaceId);
                      })
                    }
                  >
                    Accept
                  </Button>
                  <Button
                    disabled={busy}
                    data-testid={`decline-${i.workspaceName}`}
                    onClick={() =>
                      run(async () => {
                        await api.post(`/api/v1/invitations/${encodeURIComponent(i.invitationId)}/decline`);
                        onChanged();
                      })
                    }
                  >
                    Decline
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : first && !canSetUp ? (
        <p className="acp-muted" data-testid="no-invitations">
          You have not been invited yet. Ask an administrator of your organisation’s register to invite <strong>{me.email ?? 'your email address'}</strong>; the invitation will appear here.
        </p>
      ) : null}

      {canSetUp ? (
        <section className="acp-card" aria-labelledby="welcome-setup">
          <h2 id="welcome-setup">{first ? 'Set up your organisation' : 'Set up another organisation'}</h2>
          <form className="acp-stack" onSubmit={create}>
              <p className="acp-muted" data-testid="setup-intro">
                {me.service.singleOrganisation
                  ? 'You were named as the first administrator when this was installed. Name your organisation to start; you can invite your colleagues afterwards.'
                  : 'It takes a minute. You start as the administrator and can invite your colleagues afterwards.'}
              </p>
              <Field label="Name of your organisation" htmlFor="ws-name" hint="For example: Northside Trading Company">
                <input id="ws-name" className="acp-input" value={name} maxLength={100} autoComplete="organization" onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field label="Currency you keep costs in" htmlFor="ws-currency" hint="Used for budgets, costs and benefits. Choose carefully: it cannot be changed once costs are recorded.">
                <select id="ws-currency" className="acp-select" value={currency} onChange={(e) => setCurrency(e.target.value as Currency)}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {CURRENCY_LABEL[c]}
                    </option>
                  ))}
                </select>
              </Field>
              <div>
                <Button type="submit" variant="primary" disabled={busy} data-testid="create-workspace">
                  Set up
                </Button>
              </div>
          </form>
        </section>
      ) : null}
    </main>
  );
}
