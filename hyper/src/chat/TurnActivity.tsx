import { useEffect, useState } from 'react';
import { t, type Language } from '../i18n/strings';
import type { Conversation } from './reduce';

const labels = {
  thinking: 'activityThinking',
  answering: 'activityAnswering',
  reading: 'activityReading',
  searching: 'activitySearching',
  editing: 'activityEditing',
  running: 'activityRunning',
  web: 'activityWeb',
  agent: 'activityAgent',
  tool: 'activityTool',
} as const;

export function TurnActivity({ lang, turn }: { lang: Language; turn: NonNullable<Conversation['turn']> }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const activity = turn.activity;
  const label = activity && Object.hasOwn(labels, activity) ? labels[activity as keyof typeof labels] : 'working';
  const duration = new Intl.NumberFormat(lang, { style: 'unit', unit: 'second' });
  const since = (at: number) => duration.format(Math.max(0, Math.floor((now - at) / 1000)));
  return (
    <div className="chat-card">
      <span role="status">{t(lang, label)}</span>
      <p>{t(lang, 'elapsed')} {since(turn.started)} · {t(lang, 'lastOutput')} {since(turn.updated)}</p>
    </div>
  );
}
