import type { ReactNode } from 'react';

const TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\))/g;
const LIST = /^(?:([-*])|(\d+)\.)\s+(.+)$/;
const FENCE = /^\s*```/;
// The line under a table header: dashes, optionally aligned, split by pipes.
const TABLE_RULE = /^\s*\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?\s*$/;
// An escaped character, an inline code span or a pipe: only a pipe on its own splits cells.
const CELL_PART = /\\.|`[^`\n]+`|\|/g;

export type ChipActions = { copy?: (text: string) => void; fill?: (text: string) => void };

type Span = { kind: 'text' | 'code' | 'strong' | 'link'; text: string };
type Align = 'left' | 'center' | 'right' | undefined;
type Block =
  | { kind: 'code' | 'heading' | 'paragraph'; text: string }
  | { kind: 'table'; header: string[]; align: Align[]; rows: string[][] }
  | { kind: 'list'; items: { number?: number; text: string }[] };

function spans(text: string): Span[] {
  return text.split(TOKEN).map((part) => {
    if (part.startsWith('`') && part.endsWith('`')) return { kind: 'code', text: part.slice(1, -1) };
    if (part.startsWith('**') && part.endsWith('**')) return { kind: 'strong', text: part.slice(2, -2) };
    const link = /^\[([^\]]+)\]\([^)]+\)$/.exec(part);
    return link ? { kind: 'link', text: link[1] } : { kind: 'text', text: part };
  });
}

/** A line of a block as it reads on screen, without its inline markup. */
export const plainText = (text: string) => spans(text).map((span) => span.text).join('');

function inline(text: string, actions?: ChipActions): ReactNode[] {
  return spans(text).map(({ kind, text: value }, key) => {
    if (kind === 'code') {
      const action = /^\/\w/.test(value) ? actions?.fill : /^gusta\b/.test(value) ? actions?.copy : undefined;
      return action ? <button type="button" className="code-chip" key={key} onClick={() => action(value)}><code>{value}</code></button>
        : <code className="code-chip" key={key}>{value}</code>;
    }
    if (kind === 'strong') return <strong key={key}>{value}</strong>;
    return kind === 'link' ? <span key={key}>{value}</span> : value;
  });
}

/** The trimmed cells of a table line, without its outer pipes. */
function cells(line: string): string[] {
  const row = line.trim();
  const cuts = [...row.matchAll(CELL_PART)].filter(([part]) => part === '|').map((match) => match.index);
  const edges = [-1, ...cuts, row.length];
  const found = edges.slice(1).map((end, at) => row.slice(edges[at] + 1, end));
  if (cuts[0] === 0) found.shift();
  if (cuts.at(-1) === row.length - 1) found.pop();
  return found.map((cell) => cell.trim().replaceAll('\\|', '|'));
}

function table(head: string, rule: string, body: string[]): Block {
  const rows = [cells(head), ...body.map(cells)];
  // A longer row widens the table, so that nothing the answer says is left out.
  const width = Math.max(...rows.map((row) => row.length));
  const [header, ...rest] = rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
  const align = cells(rule).map((mark): Align => {
    if (mark.endsWith(':')) return mark.startsWith(':') ? 'center' : 'right';
    return mark.startsWith(':') ? 'left' : undefined;
  });
  return { kind: 'table', header, align, rows: rest };
}

export function parseText(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const startsTable = (at: number) => lines[at].includes('|') && TABLE_RULE.test(lines[at + 1] ?? '');
  const blocks: Block[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const item = LIST.exec(line);
    if (FENCE.test(line)) {
      const code = [];
      while (index < lines.length && !FENCE.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push({ kind: 'code', text: code.join('\n') });
    } else if (startsTable(index - 1)) {
      const rule = lines[index++];
      const body = [];
      while (index < lines.length && lines[index].includes('|')) body.push(lines[index++]);
      blocks.push(table(line, rule, body));
    } else if (heading) {
      blocks.push({ kind: 'heading', text: heading[1] });
    } else if (item) {
      const items = [item];
      while (index < lines.length) {
        const next = LIST.exec(lines[index]);
        if (!next || Boolean(next[1]) !== Boolean(item[1])) break;
        items.push(next);
        index++;
      }
      blocks.push({ kind: 'list', items: items.map((entry) => ({
        number: entry[2] === undefined ? undefined : Number(entry[2]), text: entry[3],
      })) });
    } else {
      const paragraph = [line];
      while (index < lines.length && lines[index].trim() && !FENCE.test(lines[index]) && !/^#{1,6}\s/.test(lines[index]) &&
        !LIST.test(lines[index]) && !startsTable(index)) paragraph.push(lines[index++]);
      blocks.push({ kind: 'paragraph', text: paragraph.join('\n') });
    }
  }
  return blocks;
}

function drawTable({ header, align, rows }: Extract<Block, { kind: 'table' }>, key: number, actions?: ChipActions) {
  // The column names name the frame, so it needs no words of its own in either language.
  const name = header.map(plainText).filter(Boolean).join(', ') || 'Table';
  const style = (column: number) => align[column] && { textAlign: align[column] };
  return (
    <div className="table-frame" key={key} role="group" aria-label={name} tabIndex={0}>
      <table>
        <thead><tr>{header.map((cell, column) => <th key={column} scope="col" style={style(column)}>{inline(cell, actions)}</th>)}</tr></thead>
        <tbody>{rows.map((row, at) => (
          <tr key={at}>{row.map((cell, column) => <td key={column} style={style(column)}>{inline(cell, actions)}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function formatText(text: string, actions?: ChipActions): ReactNode[] {
  return parseText(text).map((block, key) => {
    if (block.kind === 'code') return <pre key={key}><code>{block.text}</code></pre>;
    if (block.kind === 'table') return drawTable(block, key, actions);
    if (block.kind === 'heading') return <h3 key={key}>{inline(block.text, actions)}</h3>;
    if (block.kind !== 'list') return <p key={key}>{inline(block.text, actions)}</p>;
    const start = block.items[0].number;
    const List = start === undefined ? 'ul' : 'ol';
    return <List key={key} start={start === 1 ? undefined : start}>{block.items.map(({ number, text }, index) => {
      const previous = block.items[index - 1]?.number;
      const jump = index > 0 && number !== undefined && number !== previous && number !== previous! + 1;
      return <li key={index} value={jump ? number : undefined}>{inline(text, actions)}</li>;
    })}</List>;
  });
}
