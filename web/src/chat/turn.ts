import { useEffect, useState } from 'react';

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
  waiting: 'activityWaiting',
} as const;

/** The words for what a turn does now. */
export const activityLabel = (activity?: string) =>
  activity && Object.hasOwn(labels, activity) ? labels[activity as keyof typeof labels] : 'working';

/** The time, read again every second. */
export function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
