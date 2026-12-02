// SPDX-License-Identifier: Apache-2.0
// Tiny safe Markdown renderer: headings, paragraphs, lists, fenced code, tables, inline
// code/bold/italic/links. Emits React elements only — never raw HTML. Links are limited
// to http(s), relative and mailto targets.
import { Fragment, type ReactNode } from 'react';

function safeHref(href: string): string | undefined {
  const h = href.trim();
  if (/^(https?:\/\/|mailto:|\/|#)/i.test(h) && !/^\/\//.test(h)) return h;
  return undefined;
}

export function renderInline(text: string, keyPrefix = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyPrefix}-${k++}`;
    if (tok.startsWith('`')) out.push(<code key={key}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('**')) out.push(<strong key={key}>{tok.slice(2, -2)}</strong>);
    else if (tok.startsWith('*')) out.push(<em key={key}>{tok.slice(1, -1)}</em>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      const href = safeHref(lm[2]!);
      out.push(
        href ? (
          <a key={key} href={href} rel="noopener noreferrer nofollow" target={href.startsWith('http') ? '_blank' : undefined}>
            {lm[1]}
          </a>
        ) : (
          <span key={key}>{lm[1]}</span>
        ),
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

export function Markdown({ source }: { source: string }) {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i]!)) buf.push(lines[i++]!);
      i++;
      blocks.push(<pre key={k++}>{buf.join('\n')}</pre>);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = Math.min(h[1]!.length + 1, 6);
      const content = renderInline(h[2]!, `h${k}`);
      const Tag = `h${level}` as 'h2';
      blocks.push(<Tag key={k++}>{content}</Tag>);
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) rows.push(splitRow(lines[i++]!));
      blocks.push(
        <div key={k++} style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                {header.map((c, ci) => (
                  <th key={ci} scope="col">
                    {renderInline(c, `th${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td key={ci}>{renderInline(c, `td${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) {
        let item = lines[i]!.replace(/^\s*([-*]|\d+\.)\s+/, '');
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) item += ` ${lines[i++]!.trim()}`;
        items.push(item);
      }
      const children = items.map((it, ii) => <li key={ii}>{renderInline(it, `li${k}-${ii}`)}</li>);
      blocks.push(ordered ? <ol key={k++}>{children}</ol> : <ul key={k++}>{children}</ul>);
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' && !/^(#{1,6}\s|```|\s*([-*]|\d+\.)\s+|\s*\|)/.test(lines[i]!)) para.push(lines[i++]!);
    if (para.length === 0) {
      para.push(lines[i++]!);
    }
    blocks.push(<p key={k++}>{renderInline(para.join(' '), `p${k}`)}</p>);
  }
  return <div className="acp-md">{blocks.map((b, bi) => <Fragment key={bi}>{b}</Fragment>)}</div>;
}

/** Splits a Markdown config document into YAML front matter and body (display only). */
export function splitFrontMatter(md: string): { frontMatter: string; body: string } {
  const text = md.replace(/\r\n/g, '\n');
  if (!text.startsWith('---\n')) return { frontMatter: '', body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0) return { frontMatter: '', body: text };
  return { frontMatter: text.slice(4, end + 1), body: text.slice(end + 4).replace(/^\n/, '') };
}

export function MarkdownDocument({ source }: { source: string }) {
  const { frontMatter, body } = splitFrontMatter(source);
  return (
    <div className="acp-stack">
      {frontMatter ? (
        <details>
          <summary className="acp-small">Structured front matter (YAML)</summary>
          <pre>{frontMatter}</pre>
        </details>
      ) : null}
      <Markdown source={body} />
    </div>
  );
}
