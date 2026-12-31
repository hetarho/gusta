import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t, type Language } from '../i18n/strings';
import { CopyIcon } from './icons';

const TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\))/g;
// The indent says how deep an item stands.
const LIST = /^(\s*)(?:([-*+])|(\d+)[.)])\s+(.+)$/;
const FENCE = /^\s*```/;
const QUOTE = /^\s*>\s?/;
// The line under a table header: dashes, optionally aligned, split by pipes.
const TABLE_RULE = /^\s*\|?(?:\s*:?-+:?\s*\|)+(?:\s*:?-+:?)?\s*$/;
// An escaped character, an inline code span or a pipe: only a pipe on its own splits cells.
const CELL_PART = /\\.|`[^`\n]+`|\|/g;

/** How long a block says that it was copied. */
export const COPIED_MS = 2000;

/** What a press in a text does. A copy tells whether it succeeded, and the code blocks say so in the language given with it. */
export type ChipActions = {
  fill?: (text: string) => void;
  /** What pressing a link to this address does. Undefined for one that leads nowhere in the app: it stays text. */
  link?: (address: string) => (() => void | Promise<string | void>) | undefined;
}
  & ({ copy?: undefined } | { copy: (text: string) => Promise<boolean>; lang: Language });

type Span = { kind: 'text' | 'code' | 'strong' | 'link'; text: string; address?: string };
type Align = 'left' | 'center' | 'right' | undefined;
type Block =
  | { kind: 'code' | 'quote' | 'paragraph'; text: string }
  | { kind: 'heading'; text: string; level: number }
  | { kind: 'table'; header: string[]; align: Align[]; rows: string[][] }
  | List;
type Item = { number?: number; text: string; lists?: List[] };
type List = { kind: 'list'; items: Item[] };

function spans(text: string): Span[] {
  return text.split(TOKEN).map((part) => {
    if (part.startsWith('`') && part.endsWith('`')) return { kind: 'code', text: part.slice(1, -1) };
    if (part.startsWith('**') && part.endsWith('**')) return { kind: 'strong', text: part.slice(2, -2) };
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    return link ? { kind: 'link', text: link[1], address: link[2] } : { kind: 'text', text: part };
  });
}

/** A line of a block as it reads on screen, without its inline markup. */
export const plainText = (text: string) => spans(text).map((span) => span.text).join('');

/** The items of a list in the order they are read, those of the lists inside it too. */
export const listLines = ({ items }: List): string[] =>
  items.flatMap(({ text, lists = [] }) => [plainText(text), ...lists.flatMap(listLines)]);

function inline(text: string, actions?: ChipActions): ReactNode[] {
  return spans(text).map(({ kind, text: value, address }, key) => {
    if (kind === 'code') {
      const action = /^\/\w/.test(value) ? actions?.fill : /^gusta\b/.test(value) ? actions?.copy : undefined;
      return action ? <button type="button" className="code-chip" key={key} onClick={() => void action(value)}><code>{value}</code></button>
        : <code className="code-chip" key={key}>{value}</code>;
    }
    if (kind === 'strong') return <strong key={key}>{value}</strong>;
    if (kind !== 'link') return value;
    const follow = address && actions?.link?.(address);
    return follow ? <TextLink key={key} follow={follow}>{value}</TextLink> : <span key={key}>{value}</span>;
  });
}

function TextLink({ follow, children }: { follow: () => void | Promise<string | void>; children: ReactNode }) {
  const [failure, setFailure] = useState<string>();
  return <><button type="button" className="text-link" onClick={() => {
    setFailure(undefined);
    void Promise.resolve(follow()).then((reason) => setFailure(reason || undefined));
  }}>{children}</button>{failure && <> <span className="error" role="alert">{failure}</span></>}</>;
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

type Mark = { depth: number; number?: number; text: string };
/** How far a line is indented. A tab goes on to the next fourth column. */
const depthOf = (indent: string) => indent.replaceAll('\t', '    ').length;
const markOf = (line: string): Mark | undefined => {
  const found = LIST.exec(line);
  return found ? { depth: depthOf(found[1]), number: found[3] === undefined ? undefined : Number(found[3]), text: found[4] } : undefined;
};

/** The items at one depth as a list, or as several where the kind of the marks changes. What stands deeper belongs to the item before it. */
function nest(marks: Mark[]): List[] {
  const lists: List[] = [];
  const { depth } = marks[0];
  for (let at = 0; at < marks.length;) {
    const { number, text } = marks[at++];
    const deeper = [];
    // One column alone is a slip of the hand and no level.
    while (at < marks.length && marks[at].depth > depth + 1) deeper.push(marks[at++]);
    const item: Item = { number, text, ...(deeper.length && { lists: nest(deeper) }) };
    const last = lists.at(-1);
    if (last && (last.items[0].number === undefined) === (number === undefined)) last.items.push(item);
    else lists.push({ kind: 'list', items: [item] });
  }
  return lists;
}

export function parseText(text: string): Block[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const startsTable = (at: number) => lines[at].includes('|') && TABLE_RULE.test(lines[at + 1] ?? '');
  const blocks: Block[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = markOf(line);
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
      blocks.push({ kind: 'heading', text: heading[2], level: heading[1].length });
    } else if (QUOTE.test(line)) {
      const quote = [line];
      while (index < lines.length && QUOTE.test(lines[index])) quote.push(lines[index++]);
      blocks.push({ kind: 'quote', text: quote.map((said) => said.replace(QUOTE, '')).join('\n').trim() });
    } else if (item) {
      const marks = [item];
      while (index < lines.length) {
        // An empty line before a deeper item is only room between them.
        const at = lines[index].trim() ? index : index + 1;
        const next = markOf(lines[at] ?? '');
        if (!next || (at > index && next.depth <= item.depth + 1)) break;
        marks.push(next);
        index = at + 1;
      }
      blocks.push(...nest(marks));
    } else {
      const paragraph = [line];
      while (index < lines.length && lines[index].trim() && !FENCE.test(lines[index]) && !/^#{1,6}\s/.test(lines[index]) &&
        !LIST.test(lines[index]) && !QUOTE.test(lines[index]) && !startsTable(index)) paragraph.push(lines[index++]);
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

function drawList({ items }: List, key: number, actions?: ChipActions): ReactNode {
  const start = items[0].number;
  const Marks = start === undefined ? 'ul' : 'ol';
  return <Marks key={key} start={start === 1 ? undefined : start}>{items.map(({ number, text, lists }, index) => {
    const previous = items[index - 1]?.number;
    const jump = index > 0 && number !== undefined && number !== previous && number !== previous! + 1;
    return (
      <li key={index} value={jump ? number : undefined}>
        {inline(text, actions)}{lists?.map((list, at) => drawList(list, at, actions))}
      </li>
    );
  })}</Marks>;
}

/** A code block with its copy button. The button stands beside the part that scrolls. Its key says which block it is, so what it tells of a copy is of that block. */
function CodeBlock({ text, copy, lang }: { text: string; copy: (text: string) => Promise<boolean>; lang: Language }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => { shown.current = false; clearTimeout(timer.current); };
  }, []);
  const press = async () => {
    const done = await copy(text);
    if (!shown.current) return;
    clearTimeout(timer.current);
    setCopied(done);
    if (done) timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <div className="code-frame">
      <pre><code>{text}</code></pre>
      <button type="button" className="code-copy" aria-label={t(lang, 'copyCode')} onClick={() => void press()}><CopyIcon /></button>
      <span className="code-copied" role="status">{copied && t(lang, 'codeCopied')}</span>
    </div>
  );
}

type Code = { id: number; text: string };
// What the start of a closing fence leaves at the end of a block still being written.
const FENCE_START = /^\n?[ \t]*`{0,2}$/;

/** The code blocks of a text. One that the text before it (`was`) held too keeps its id, wherever it stands now. */
function identify(texts: string[], was: Code[]): Code[] {
  const last = was.at(-1);
  // Only the last block can still have been written: it goes on, or loses the start of its closing fence.
  const goesOn = (old: Code, text = '') => old.text === text ||
    (old === last && (text.startsWith(old.text) || (old.text.startsWith(text) && FENCE_START.test(old.text.slice(text.length)))));
  let ids: (number | undefined)[];
  if (was.length <= texts.length && was.every((old, at) => goesOn(old, texts[at]))) ids = texts.map((_, at) => was[at]?.id);
  else {
    // A final answer can leave out what stood above, so equal blocks are paired from the end.
    const left = [...was];
    ids = texts.toReversed().map((text) => {
      const at = left.findLastIndex((old) => old.text === text);
      return at < 0 ? undefined : left.splice(at, 1)[0].id;
    }).reverse();
    if (last && left.includes(last)) {
      const at = texts.findIndex((text, index) => ids[index] === undefined && goesOn(last, text));
      if (at >= 0) ids[at] = last.id;
    }
  }
  let next = Math.max(-1, ...was.map(({ id }) => id)) + 1;
  return texts.map((text, at) => ({ id: ids[at] ?? next++, text }));
}

const codesOf = (text: string, was: Code[] = []) =>
  identify(parseText(text).flatMap((block) => (block.kind === 'code' ? [block.text] : [])), was);

/** A text that can change while it is shown, as an answer does until it ends. Its code blocks stay the same ones. */
export function LiveText({ text, actions }: { text: string; actions?: ChipActions }) {
  const [drawn, setDrawn] = useState(() => ({ text, codes: codesOf(text) }));
  let { codes } = drawn;
  if (drawn.text !== text) {
    codes = codesOf(text, codes);
    setDrawn({ text, codes });
  }
  return formatText(text, actions, codes);
}

export function formatText(text: string, actions?: ChipActions, codes = codesOf(text)): ReactNode[] {
  let code = 0;
  return parseText(text).map((block, key) => {
    if (block.kind === 'code') {
      const { id } = codes[code++];
      return actions?.copy ? <CodeBlock key={`code-${id}`} text={block.text} copy={actions.copy} lang={actions.lang} />
        : <pre key={key}><code>{block.text}</code></pre>;
    }
    if (block.kind === 'table') return drawTable(block, key, actions);
    if (block.kind === 'quote') return <blockquote key={key}>{inline(block.text, actions)}</blockquote>;
    if (block.kind === 'heading') {
      // The view has the levels above. A third step is the last that differs at this text size.
      const Heading = block.level === 1 ? 'h3' : block.level === 2 ? 'h4' : 'h5';
      return <Heading key={key}>{inline(block.text, actions)}</Heading>;
    }
    return block.kind === 'list' ? drawList(block, key, actions) : <p key={key}>{inline(block.text, actions)}</p>;
  });
}
