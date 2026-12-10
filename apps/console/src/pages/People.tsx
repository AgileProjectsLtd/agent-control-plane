// SPDX-License-Identifier: Apache-2.0
// People: who belongs to this workspace, what each person's roles allow, and inviting colleagues.
import { useState, type FormEvent } from 'react';
import { BUILTIN_ROLES, EMAIL_REGEX, LIMITS, ROLE_DEFINITIONS, type BuiltinRole, type Invitation, type InvitationCreated, type Member } from '@acp/contracts';
import { Alert, Badge, Button, Dialog, EmptyState, Field, Spinner, Table, useAsync } from '@acp/ui';
import { api } from '../api';
import { withBase } from '../base';
import { usePeople } from '../components/lookups';
import { LoadProblem, Problem } from '../errors';
import { day } from '../format';
import { useSession } from '../session';
import { roleLabel, roleList } from '../words';

/** The address a colleague opens to sign in: this console. The person inviting passes it on. */
export function signInLink(origin: string = window.location.origin): string {
  return `${origin}${withBase('/')}`;
}

/** What to tell the person who has just invited someone, from what the sign-in service did for the address. */
export function invitedMessage(email: string, account: InvitationCreated['account']): string {
  if (account === 'created') return `${email} is invited and has been emailed a temporary password. Send them the address above.`;
  if (account === 'resent') return `${email} is invited and has been emailed a new temporary password.`;
  if (account === 'exists') return `${email} is invited. They already have an account, so no email was sent: tell them to sign in.`;
  return `${email} is invited. Remember to tell them: no email goes out.`;
}

function RolePicker({ value, onChange, idPrefix }: { value: BuiltinRole[]; onChange: (roles: BuiltinRole[]) => void; idPrefix: string }) {
  return (
    <fieldset className="choice-set">
      <legend className="use-case-form__label">Roles</legend>
      <div className="choice-grid choice-grid--tight">
        {BUILTIN_ROLES.map((r) => (
          <label key={r} className={`choice${value.includes(r) ? ' choice--on' : ''}`}>
            <input type="checkbox" id={`${idPrefix}-${r}`} checked={value.includes(r)} onChange={(e) => onChange(e.target.checked ? BUILTIN_ROLES.filter((x) => x === r || value.includes(x)) : value.filter((x) => x !== r))} data-testid={`${idPrefix}-${r}`} />
            <span>
              <strong>{ROLE_DEFINITIONS[r].label}</strong>
              <span className="acp-muted acp-small">{ROLE_DEFINITIONS[r].description}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function PeoplePage() {
  const s = useSession();
  const admin = s.can('members.admin');
  // The demo's people are fixed: inviting, changing roles and removing are not offered there.
  const manage = admin && !s.demo;
  const { members, reload: reloadMembers } = usePeople();
  const membersState = useAsync(() => api.data<Member[]>('/api/v1/members'), []);
  const invitations = useAsync(async () => (manage ? api.data<Invitation[]>('/api/v1/invitations') : []), [manage]);
  const [email, setEmail] = useState('');
  const [roles, setRoles] = useState<BuiltinRole[]>(['owner']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [invited, setInvited] = useState<string>();
  const [editing, setEditing] = useState<Member>();
  const [editRoles, setEditRoles] = useState<BuiltinRole[]>([]);
  const [removing, setRemoving] = useState<Member>();
  const link = signInLink();
  // An installation emails the invited person; the local test harness emails nobody.
  const emailed = s.me.service.singleOrganisation;

  const reload = () => {
    membersState.reload();
    reloadMembers();
    invitations.reload();
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
      setEditing(undefined);
      setRemoving(undefined);
    }
  };
  const invite = (e: FormEvent) => {
    e.preventDefault();
    setInvited(undefined);
    const address = email.trim().toLowerCase();
    if (!EMAIL_REGEX.test(address)) return setError(new Error('Type your colleague’s email address'));
    if (roles.length === 0) return setError(new Error('Choose at least one role'));
    void run(async () => {
      const made = await api.post<InvitationCreated>('/api/v1/invitations', { email: address, roles });
      setInvited(invitedMessage(address, made.data.account));
      setEmail('');
      s.refresh();
    });
  };
  const list = membersState.data ?? members;
  const open = (invitations.data ?? []).filter((i) => i.status === 'pending');

  return (
    <div className="acp-stack">
      <div className="page-head">
        <div>
          <h1>People</h1>
          <p className="acp-muted">Everyone here can see the list of use cases. A person’s roles decide what else they can do.</p>
        </div>
      </div>
      <Problem error={error} />
      {membersState.loading && !membersState.data ? <Spinner label="Loading people" /> : null}
      {membersState.error ? <LoadProblem error={membersState.error} onRetry={membersState.reload} /> : null}
      <Table
        caption="Members"
        rows={list}
        rowKey={(m) => m.userId}
        columns={[
          {
            key: 'who',
            header: 'Person',
            sortValue: (m: Member) => m.displayName ?? m.email,
            render: (m: Member) => (
              <span data-testid={`member-${m.email}`}>
                <strong>{m.displayName ?? m.email}</strong>
                {m.displayName ? <span className="acp-muted acp-small cell-sub">{m.email}</span> : null}
                {m.userId === s.me.userId ? <span className="acp-muted acp-small"> (you)</span> : null}
              </span>
            ),
          },
          { key: 'roles', header: 'Roles', render: (m: Member) => <span data-testid={`roles-${m.email}`}>{roleList(m.roles)}</span> },
          { key: 'since', header: 'Joined', sortValue: (m: Member) => m.addedAt, render: (m: Member) => day(m.addedAt) },
          ...(manage
            ? [
                {
                  key: 'actions',
                  header: 'Change',
                  render: (m: Member) => (
                    <span className="acp-row">
                      <Button size="small" disabled={busy} onClick={() => (setEditing(m), setEditRoles(m.roles))} data-testid={`change-roles-${m.email}`}>
                        Change roles
                      </Button>
                      <Button size="small" variant="ghost" disabled={busy} onClick={() => setRemoving(m)} data-testid={`remove-${m.email}`}>
                        Remove
                      </Button>
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />

      {manage ? (
        <>
          <section className="acp-card" aria-labelledby="invite-title">
            <h2 id="invite-title">Invite a colleague</h2>
            {emailed ? (
              <Alert tone="info">
                <p data-testid="email-sent">
                  <strong>Your colleague is emailed a temporary password</strong> at the address you type, and chooses their own password when they first sign in. Send them this address too, in case the email does not say where to sign in.
                </p>
                <p>
                  <a href={link} data-testid="sign-in-link">
                    {link}
                  </a>
                </p>
                <p className="acp-small">The temporary password works for {LIMITS.temporaryPasswordDays} days. If it lapses, withdraw the invitation and invite them again.</p>
              </Alert>
            ) : (
              <Alert tone="warn">
                <p data-testid="no-email-sent">
                  <strong>No email is sent from this local server.</strong> The invitation is waiting when the person with this address signs in.
                </p>
              </Alert>
            )}
            <form className="acp-stack" onSubmit={invite} data-testid="invite-form">
              <Field label="Their email address" htmlFor="invite-email" hint={emailed ? 'Their account is made for exactly this address.' : undefined}>
                <input id="invite-email" type="email" className="acp-input" value={email} maxLength={320} autoComplete="off" onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <RolePicker value={roles} onChange={setRoles} idPrefix="invite-role" />
              <div className="acp-row">
                <Button type="submit" variant="primary" disabled={busy} data-testid="send-invitation">
                  Invite
                </Button>
                {invited ? (
                  <span role="status" data-testid="invited">
                    {invited}
                  </span>
                ) : null}
              </div>
            </form>
          </section>

          <section aria-labelledby="invitations-title">
            <h2 id="invitations-title">Invitations not yet accepted</h2>
            <Table
              caption={`Open for ${LIMITS.invitationDays} days`}
              rows={open}
              rowKey={(i) => i.invitationId}
              empty={<EmptyState title="No invitations are waiting" />}
              columns={[
                { key: 'email', header: 'Email address', render: (i: Invitation) => <span data-testid={`invitation-${i.email}`}>{i.email}</span> },
                { key: 'roles', header: 'Roles', render: (i: Invitation) => roleList(i.roles) },
                { key: 'until', header: 'Open until', render: (i: Invitation) => day(i.expiresAt) },
                {
                  key: 'actions',
                  header: 'Change',
                  render: (i: Invitation) => (
                    <Button size="small" variant="ghost" disabled={busy} onClick={() => void run(async () => void (await api.del(`/api/v1/invitations/${encodeURIComponent(i.invitationId)}`)))} data-testid={`withdraw-invitation-${i.email}`}>
                      Withdraw
                    </Button>
                  ),
                },
              ]}
            />
          </section>
        </>
      ) : null}

      <section aria-labelledby="roles-title">
        <h2 id="roles-title">What each role can do</h2>
        <dl className="facts acp-card">
          {BUILTIN_ROLES.map((r) => (
            <div key={r}>
              <dt>{roleLabel(r)}</dt>
              <dd>
                {ROLE_DEFINITIONS[r].description} {s.hasRole(r) ? <Badge tone="info">You</Badge> : null}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <Dialog
        open={Boolean(editing)}
        wide
        title={editing ? `Roles for ${editing.displayName ?? editing.email}` : ''}
        onClose={() => setEditing(undefined)}
        actions={
          <>
            <Button onClick={() => setEditing(undefined)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={busy || editRoles.length === 0}
              data-testid="save-roles"
              onClick={() =>
                void run(async () => {
                  await api.put(`/api/v1/members/${encodeURIComponent(editing!.userId)}`, { roles: editRoles });
                  if (editing!.userId === s.me.userId) s.refresh();
                })
              }
            >
              Save roles
            </Button>
          </>
        }
      >
        <RolePicker value={editRoles} onChange={setEditRoles} idPrefix="edit-role" />
        <p className="acp-muted acp-small">A workspace always keeps at least one administrator.</p>
      </Dialog>
      <Dialog
        open={Boolean(removing)}
        title={removing ? `Remove ${removing.displayName ?? removing.email}?` : ''}
        onClose={() => setRemoving(undefined)}
        actions={
          <>
            <Button onClick={() => setRemoving(undefined)}>Cancel</Button>
            <Button variant="danger" disabled={busy} data-testid="remove-confirm" onClick={() => void run(async () => void (await api.del(`/api/v1/members/${encodeURIComponent(removing!.userId)}`)))}>
              Remove
            </Button>
          </>
        }
      >
        <p>They will no longer be able to open this workspace. What they recorded stays, and they can be invited again.</p>
      </Dialog>
    </div>
  );
}
