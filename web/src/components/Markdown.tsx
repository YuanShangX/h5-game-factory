import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

type BlockNode =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'list'; ordered: boolean; start: number; items: Array<{ text: string; checked: boolean | null; subBlocks?: BlockNode[] }> }
  | { type: 'table'; headers: string[]; aligns: Array<'left' | 'center' | 'right' | undefined>; rows: string[][] }
  | { type: 'paragraph'; lines: string[] };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = stripped.split('|').map((c) => c.trim());
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseBlocks(source: string): BlockNode[] {
  const normalized = source.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)\s*$/);
    if (fenceMatch) {
      const fence = fenceMatch[1]!;
      const lang = fenceMatch[2] || '';
      const fenceChar = fence[0]!;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const current = lines[i]!;
        if (new RegExp(`^\\s*${fenceChar}{${fence.length},}\\s*$`).test(current)) {
          i += 1;
          break;
        }
        codeLines.push(current);
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // 2. Horizontal rule
    if (/^\s*(?:-\s*){3,}$/.test(line) || /^\s*(?:\*\s*){3,}$/.test(line) || /^\s*(?:_\s*){3,}$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // 3. ATX Heading (# .. ######, tolerant of missing space when unambiguous like ###标题)
    const headingMatch = line.match(/^\s*(#{1,6})(?:\s+|(?=[^\s#]))(.+?)\s*#*\s*$/);
    if (headingMatch) {
      const level = Math.min(6, Math.max(1, headingMatch[1]!.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ type: 'heading', level, text: headingMatch[2]!.trim() });
      i += 1;
      continue;
    }

    // 4. GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      const sepCells = splitTableRow(lines[i + 1]!);
      const aligns = sepCells.map((c) => {
        if (c.startsWith(':') && c.endsWith(':')) return 'center' as const;
        if (c.endsWith(':')) return 'right' as const;
        if (c.startsWith(':')) return 'left' as const;
        return undefined;
      });
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: 'table', headers, aligns, rows });
      continue;
    }

    // 5. Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 6. Unordered or Ordered List
    const ulMatch = line.match(/^(\s*)([-*+])\s+(.*)$/);
    const olMatch = !ulMatch ? line.match(/^(\s*)(\d+)[.)]\s+(.*)$/) : null;
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const baseIndent = (ulMatch?.[1] ?? olMatch?.[1] ?? '').length;
      const start = olMatch ? Number(olMatch[2]) || 1 : 1;
      const items: Array<{ text: string; checked: boolean | null; subLines: string[] }> = [];

      while (i < lines.length) {
        const cur = lines[i]!;
        if (!cur.trim()) {
          if (i + 1 < lines.length) {
            const next = lines[i + 1]!;
            const nextList = ordered ? next.match(/^(\s*)(\d+)[.)]\s+/) : next.match(/^(\s*)([-*+])\s+/);
            const nextIndented = next.match(/^(\s+)\S/);
            if ((nextList && nextList[1]!.length >= baseIndent) || (nextIndented && nextIndented[1]!.length > baseIndent)) {
              i += 1;
              continue;
            }
          }
          break;
        }

        const itemMatch = ordered
          ? cur.match(/^(\s*)(\d+)[.)]\s+(.*)$/)
          : cur.match(/^(\s*)([-*+])\s+(.*)$/);
        const anyListMatch = cur.match(/^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/);

        if (itemMatch && itemMatch[1]!.length === baseIndent) {
          let itemBody = itemMatch[3]!;
          let checked: boolean | null = null;
          const taskMatch = itemBody.match(/^\[([ xX])\]\s+(.*)$/);
          if (taskMatch) {
            checked = taskMatch[1]!.toLowerCase() === 'x';
            itemBody = taskMatch[2]!;
          }
          items.push({ text: itemBody, checked, subLines: [] });
          i += 1;
        } else if (anyListMatch && anyListMatch[1]!.length > baseIndent && items.length > 0) {
          items[items.length - 1]!.subLines.push(cur.slice(Math.min(cur.length, baseIndent + 2)));
          i += 1;
        } else if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          items[items.length - 1]!.subLines.push(cur.trim());
          i += 1;
        } else {
          break;
        }
      }

      blocks.push({
        type: 'list',
        ordered,
        start,
        items: items.map((item) => ({
          text: item.text,
          checked: item.checked,
          subBlocks: item.subLines.length ? parseBlocks(item.subLines.join('\n')) : undefined,
        })),
      });
      continue;
    }

    // 7. Setext Heading (underline === or ---)
    if (i + 1 < lines.length && /^\s*(=+|-+)\s*$/.test(lines[i + 1]!) && trimmed.length < 120) {
      const isH1 = lines[i + 1]!.trim().startsWith('=');
      blocks.push({ type: 'heading', level: isH1 ? 1 : 2, text: trimmed });
      i += 2;
      continue;
    }

    // 8. Paragraph
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^\s*(`{3,}|~{3,})/.test(next) ||
        /^\s*#{1,6}(?:\s+|(?=[^\s#]))/.test(next) ||
        /^\s*>\s?/.test(next) ||
        /^\s*(?:[-*+]|\d+[.)])\s+/.test(next) ||
        /^\s*(?:-\s*){3,}$/.test(next) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'paragraph', lines: paraLines });
  }

  return blocks;
}

function isSafeHref(href: string): boolean {
  const clean = href.trim();
  return (
    clean.startsWith('http://') ||
    clean.startsWith('https://') ||
    clean.startsWith('mailto:') ||
    clean.startsWith('/api/')
  );
}

const INLINE_PATTERN =
  /(`+[^`]+`+|\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*(?!\s)[^*\n]+(?<!\s)\*|\[[^\]]+\]\([^)\s]+\)|https?:\/\/[^\s<)]+)/g;

function renderInline(text: string, keyPrefix = 'in'): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  const regex = new RegExp(INLINE_PATTERN.source, 'g');

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${match.index}`;

    if (token.startsWith('`')) {
      const tickLen = token.match(/^`+/)?.[0].length ?? 1;
      const inner = token.slice(tickLen, token.length - tickLen);
      nodes.push(
        <code key={key} className="md-inline-code">
          {inner}
        </code>,
      );
    } else if (token.startsWith('***') && token.endsWith('***')) {
      nodes.push(
        <strong key={key}>
          <em>{renderInline(token.slice(3, -3), key)}</em>
        </strong>,
      );
    } else if ((token.startsWith('**') && token.endsWith('**')) || (token.startsWith('__') && token.endsWith('__'))) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={key}>{renderInline(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (linkMatch && isSafeHref(linkMatch[2]!)) {
        nodes.push(
          <a key={key} href={linkMatch[2]} target="_blank" rel="noreferrer" className="md-link">
            {renderInline(linkMatch[1]!, key)}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      nodes.push(
        <a key={key} href={token} target="_blank" rel="noreferrer" className="md-link">
          {token}
        </a>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span>{lang || 'text'}</span>
        <button type="button" className="md-copy-btn" onClick={onCopy} title="复制代码">
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderBlocks(blocks: BlockNode[], prefix = 'b'): React.ReactNode {
  return blocks.map((block, idx) => {
    const key = `${prefix}-${idx}`;
    switch (block.type) {
      case 'heading': {
        const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
        return (
          <Tag key={key} className={`md-h md-h${block.level}`}>
            {renderInline(block.text, key)}
          </Tag>
        );
      }
      case 'code':
        return <CodeBlock key={key} lang={block.lang} code={block.code} />;
      case 'hr':
        return <hr key={key} className="md-hr" />;
      case 'blockquote':
        return (
          <blockquote key={key} className="md-quote">
            {renderBlocks(parseBlocks(block.lines.join('\n')), `${key}-q`)}
          </blockquote>
        );
      case 'table':
        return (
          <div key={key} className="md-table-wrap">
            <table className="md-table">
              <thead>
                <tr>
                  {block.headers.map((header, cIdx) => (
                    <th key={cIdx} style={{ textAlign: block.aligns[cIdx] }}>
                      {renderInline(header, `${key}-th-${cIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {block.headers.map((_, cIdx) => (
                      <td key={cIdx} style={{ textAlign: block.aligns[cIdx] }}>
                        {renderInline(row[cIdx] ?? '', `${key}-td-${rIdx}-${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case 'list': {
        const ListTag = block.ordered ? 'ol' : 'ul';
        return (
          <ListTag key={key} start={block.ordered ? block.start : undefined} className="md-list">
            {block.items.map((item, itemIdx) => (
              <li key={itemIdx} className={item.checked !== null ? 'md-task-item' : undefined}>
                {item.checked !== null && (
                  <input type="checkbox" checked={item.checked} readOnly tabIndex={-1} className="md-checkbox" />
                )}
                <span>{renderInline(item.text, `${key}-li-${itemIdx}`)}</span>
                {item.subBlocks && renderBlocks(item.subBlocks, `${key}-sub-${itemIdx}`)}
              </li>
            ))}
          </ListTag>
        );
      }
      case 'paragraph':
        return (
          <p key={key} className="md-p">
            {block.lines.map((line, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInline(line, `${key}-l-${lIdx}`)}
              </React.Fragment>
            ))}
          </p>
        );
    }
  });
}

export function Markdown({ content, className = '' }: { content: string; className?: string }) {
  if (!content || !content.trim()) return null;
  const blocks = parseBlocks(content);
  return <div className={`md-prose ${className}`.trim()}>{renderBlocks(blocks)}</div>;
}
