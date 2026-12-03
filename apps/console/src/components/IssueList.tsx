// SPDX-License-Identifier: Apache-2.0
import { Badge } from '@acp/ui';

/** The server's validation findings for a document, one row per field. */
export function IssueList({ issues }: { issues: Array<{ path: string; message: string; severity?: string }> }) {
  if (!issues.length) return null;
  return (
    <div className="acp-table-wrap">
      <table className="acp-table" data-testid="validation-issues">
        <caption>Validation issues</caption>
        <thead>
          <tr>
            <th scope="col">Field path</th>
            <th scope="col">Severity</th>
            <th scope="col">Message</th>
          </tr>
        </thead>
        <tbody>
          {issues.map((i, n) => (
            <tr key={n}>
              <td>
                <code>{i.path}</code>
              </td>
              <td>
                <Badge tone={i.severity === 'warning' ? 'warn' : 'danger'}>{i.severity ?? 'error'}</Badge>
              </td>
              <td>{i.message}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
