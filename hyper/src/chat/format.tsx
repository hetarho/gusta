import type { ReactNode } from 'react';

const TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\))/g;
const LIST = /^(?:([-*])|(\d+)\.)\s+(.+)$/;
const FENCE = /^\s*```/;

export type ChipActions = { copy?: (text: string) => void; fill?: (text: string) => void };

function inline(text: string, actions?: ChipActions): ReactNode[] {
  return text.split(TOKEN).map((part, key) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      const value = part.slice(1, -1);
      const action = /^\/\w/.test(value) ? actions?.fill : /^gusta\b/.test(value) ? actions?.copy : undefined;
      return action ? <button type="button" className="code-chip" key={key} onClick={() => action(value)}><code>{value}</code></button>
        : <code className="code-chip" key={key}>{value}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={key}>{part.slice(2, -2)}</strong>;
    const link = /^\[([^\]]+)\]\([^)]+\)$/.exec(part);
    return link ? <span key={key}>{link[1]}</span> : part;
  });
}

export function formatText(text: string, actions?: ChipActions): ReactNode[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const key = index;
    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    const item = LIST.exec(line);
    if (FENCE.test(line)) {
      const code = [];
      while (index < lines.length && !FENCE.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      blocks.push(<pre key={key}><code>{code.join('\n')}</code></pre>);
    } else if (heading) {
      blocks.push(<h3 key={key}>{inline(heading[1], actions)}</h3>);
    } else if (item) {
      const List = item[1] ? 'ul' : 'ol';
      const start = item[2] === undefined ? undefined : Number(item[2]);
      const items = [item];
      while (index < lines.length) {
        const next = LIST.exec(lines[index]);
        if (!next || Boolean(next[1]) !== Boolean(item[1])) break;
        items.push(next);
        index++;
      }
      blocks.push(<List key={key} start={start === 1 ? undefined : start}>{items.map((entry, index) => {
        const number = Number(entry[2]);
        const previous = Number(items[index - 1]?.[2]);
        const jump = index > 0 && entry[2] !== undefined && number !== previous && number !== previous + 1;
        return <li key={index} value={jump ? number : undefined}>{inline(entry[3], actions)}</li>;
      })}</List>);
    } else {
      const paragraph = [line];
      while (index < lines.length && lines[index].trim() && !FENCE.test(lines[index]) && !/^#{1,6}\s/.test(lines[index]) &&
        !LIST.test(lines[index])) paragraph.push(lines[index++]);
      blocks.push(<p key={key}>{inline(paragraph.join('\n'), actions)}</p>);
    }
  }
  return blocks;
}
