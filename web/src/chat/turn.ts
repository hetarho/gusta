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

/** The time, read again every second or `interval`, and when the page becomes visible again. */
export function useNow(interval = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const read = () => setNow(Date.now());
    const timer = setInterval(read, interval);
    document.addEventListener('visibilitychange', read);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [interval]);
  return now;
}
