// SPDX-License-Identifier: Apache-2.0
// What went wrong, in words for the person in front of the screen: no codes, ids or technical detail.
import { Link } from 'react-router-dom';
import { ruleDefinition } from '@acp/contracts';
import { Alert, Button } from '@acp/ui';
import { ApiError, issuesOf } from './api';
import { sentence } from './format';

export interface ProblemText {
  message: string;
  /** The rule that stopped the step, when one did. */
  rule?: { id: string; label: string };
  /** Individual things to put right. */
  points: string[];
}

const GENERIC: Record<string, string> = {
  unauthenticated: 'Your sign-in has ended. Sign in again to carry on.',
  rate_limited: 'Too many requests just now. Wait a moment and try again.',
  dependency_unavailable: 'Agent Control Plane is busy. Wait a moment and try again.',
  internal_error: 'Something went wrong in Agent Control Plane. Try again; if it keeps happening, tell your administrator.',
  invalid_response: 'Agent Control Plane gave an answer this page could not read. Try again.',
  payload_too_large: 'That is too much to save in one go. Shorten it and try again.',
  config_unavailable: 'Agent Control Plane is not ready yet. Try again in a moment.',
};

export function problemText(e: unknown): ProblemText {
  if (!(e instanceof ApiError)) {
    // A request that never reached the API (offline, blocked) is a TypeError from fetch.
    if (e instanceof TypeError) return { message: 'Could not reach Agent Control Plane. Check your connection and try again.', points: [] };
    return { message: e instanceof Error && e.message ? sentence(e.message) : 'Something went wrong. Try again.', points: [] };
  }
  const ruleId = (e.details as { ruleId?: unknown } | undefined)?.ruleId;
  const def = typeof ruleId === 'string' ? ruleDefinition(ruleId) : undefined;
  const rule = def ? { id: def.id, label: def.label } : undefined;
  const points = issuesOf(e)
    .filter((i) => i.severity !== 'warning')
    .map((i) => sentence(i.message));
  if (e.code === 'forbidden' && /^missing permission/i.test(e.message)) return { message: 'Your role does not allow this. Ask an administrator if you need it.', points };
  if (e.code === 'not_found') return { message: `${sentence(e.message).replace(/\.$/, '')}. It may have been removed.`, points };
  // An invitation whose email could not be sent was not recorded: say that, not that something is busy.
  if (e.code === 'dependency_unavailable' && /could not be emailed/i.test(e.message)) return { message: 'The invitation could not be emailed, so it was not recorded. Try again in a moment.', points };
  const generic = GENERIC[e.code];
  if (generic) return { message: generic, points };
  // Rule messages name their rule in brackets; the rule is shown separately with a link, so the bracket goes.
  const message = sentence(e.message.replace(/\s*\(rule:[^)]*\)\s*$/i, ''));
  return { message, rule, points };
}

/** A problem with an action the person just tried. When a rule stopped it, the rule is named and linked. */
export function Problem({ error, onRetry, testId = 'problem' }: { error: unknown; onRetry?: () => void; testId?: string }) {
  if (!error) return null;
  const p = problemText(error);
  return (
    <Alert tone="danger" role="alert">
      <div data-testid={testId}>
        <p>{p.message}</p>
        {p.points.length ? (
          <ul>
            {p.points.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        ) : null}
        {p.rule ? (
          <p data-testid="blocking-rule">
            This is the rule “{p.rule.label}”. <Link to={`/rules#rule-${p.rule.id}`}>See the rules</Link>
          </p>
        ) : null}
        {onRetry ? (
          <p>
            <Button size="small" onClick={onRetry}>
              Try again
            </Button>
          </p>
        ) : null}
      </div>
    </Alert>
  );
}

/** A page (or part of one) that could not be loaded. */
export function LoadProblem({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return <Problem error={error} onRetry={onRetry} testId="load-problem" />;
}
