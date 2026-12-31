import { readFileSync } from 'node:fs';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { mount, openSettings } from '../../test/harness';
import { browserSpeech, isInterruption, type RecognizerEvents, type Speech, type SpeechScope } from './speech';
import { VOICE } from './useVoice';

let app: Awaited<ReturnType<typeof mount>> | undefined;
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app?.unmount();
  app = undefined;
});

function fakeSpeech() {
  const sessions: { lang: string; events: RecognizerEvents; live: boolean }[] = [];
  const readings: { parts: string[]; lang: string; done: () => void; live: boolean }[] = [];
  const speech: Speech = {
    recognizer: { listen(lang, events) {
      const session = { lang, events, live: true };
      sessions.push(session);
      return () => { session.live = false; };
    } },
    speaker: { speak(parts, lang, done) {
      const reading = { parts, lang, done, live: true };
      readings.push(reading);
      return () => { reading.live = false; };
    } },
  };
  const session = () => sessions.findLast((item) => item.live)!;
  return {
    speech, sessions, readings,
    /** How many recognition sessions are running. */
    hearing: () => sessions.filter((item) => item.live).length,
    hear: (text: string, final = false) => act(async () => session().events.heard(text, final)),
    end: (error?: string) => act(async () => {
      const ended = session();
      ended.live = false;
      ended.events.ended(error);
    }),
    finishReading: () => act(async () => {
      const reading = readings.at(-1)!;
      reading.live = false;
      reading.done();
    }),
  };
}

async function open(answers?: Record<string, unknown>) {
  const fake = fakeSpeech();
  app = await mount({ speech: fake.speech, answers });
  await app.open();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  return fake;
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const draft = () => app!.host.querySelector<HTMLTextAreaElement>('#draft')!.value;
const pressed = () => app!.button('Voice mode')!.getAttribute('aria-pressed');
const indicated = () => Boolean(app!.host.querySelector('.voice-live'));
const reading = 'Reading the reply. Tap or talk to stop.';
const pausing = 'Sends after a pause. Tap to cancel.';
const middle = () => app!.host.querySelector('.tool-status')!;
/** The buttons of the tool row that are tools, by name: the middle's own button is not one. */
const tools = () => [...app!.host.querySelectorAll('.tool-row > button.tool')].map((element) => element.getAttribute('aria-label'));

it('shows what is heard in the composer and sends it after a pause without speech', async () => {
  const fake = await open();
  expect(pressed()).toBe('false');
  expect(fake.sessions).toEqual([]);
  await app!.click('Voice mode');
  expect(fake.sessions[0].lang).toBe('en');

  await fake.hear('check the');
  expect(draft()).toBe('check the');
  await wait(VOICE.pauseMs - 1);
  await fake.hear('check the build', true);
  // The browser ends a session after an utterance; the next one adds to the same message.
  await fake.end();
  await wait(VOICE.pauseMs - 1);
  await fake.hear('and report');
  expect(draft()).toBe('check the build and report');
  await wait(VOICE.pauseMs - 1);
  expect(app!.post).not.toHaveBeenCalled();

  await wait(1);
  expect(app!.frames()).toEqual([{ type: 'send', text: 'check the build and report' }]);
  expect(draft()).toBe('');
  expect(fake.hearing()).toBe(0);
  expect(middle().textContent).toBe('Waiting for the reply');
});

it('refreshes file retention when a voice message is accepted', async () => {
  const list = '/api/rooms/sample/files';
  const id = '00000000-0000-4000-8000-000000000001';
  const name = 'notes.zip';
  const file = { id, name, bytes: 3, removed: false, removesAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() };
  const answers = { [list]: { files: [file] } };
  const fake = await open(answers);
  await app!.frame({ type: 'start', text: `[File ${name} · /files/${id}/${name}]` });
  await app!.frame({ type: 'answer', text: 'Read it.' });
  const details = () => app!.host.querySelector('.file-row-meta')?.textContent;
  expect(details()).toContain('Removed in 1 day');
  answers[list] = { files: [{ ...file, removesAt: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString() }] };
  await app!.click('Voice mode');
  await fake.hear('please continue');
  await wait(VOICE.pauseMs);
  expect(app!.frames()).toContainEqual({ type: 'send', text: 'please continue' });
  expect(details()).toContain('Removed in 2 days');
});

it('sends nothing when the pause is cancelled or the composer is edited', async () => {
  const fake = await open();
  await app!.type('#draft', 'Please');
  await app!.click('Voice mode');
  await fake.hear('delete the branch');
  expect(draft()).toBe('Please delete the branch');
  const cancelled = fake.sessions[0];
  await app!.click(pausing);
  expect(draft()).toBe('Please');
  // A new session: the cancelled words cannot come back.
  expect(cancelled.live).toBe(false);
  expect(fake.hearing()).toBe(1);
  await wait(VOICE.pauseMs * 2);
  expect(app!.post).not.toHaveBeenCalled();

  await fake.hear('delete');
  await app!.type('#draft', 'Please wait');
  await wait(VOICE.pauseMs * 2);
  expect(app!.post).not.toHaveBeenCalled();
  await fake.hear('for the review');
  expect(draft()).toBe('Please wait for the review');
});

it('keeps the words in the composer while a turn blocks sending', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await app!.frame({ type: 'start', text: 'Started elsewhere' });
  await fake.hear('also update the notes');
  await wait(VOICE.pauseMs);
  expect(app!.post).not.toHaveBeenCalled();
  expect(draft()).toBe('also update the notes');
  expect(fake.hearing()).toBe(1);
});

it('ends voice mode when the settings sheet covers the indicator', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await app!.frame({ type: 'start', text: 'Look further', speaker: 'claude' });
  await app!.frame({ type: 'answer', text: 'This needs a wider scope.',
    setting: { key: 'yammy-level', value: 'design', why: 'More', current: 'quality' } });
  expect(fake.readings[0].live).toBe(true);

  await app!.click('Change and run again');
  expect(app!.host.querySelector('[role="dialog"]')).not.toBeNull();
  expect(fake.hearing()).toBe(0);
  expect(fake.readings[0].live).toBe(false);
  expect(indicated()).toBe(false);
  // Closing the sheet does not turn the mic back on.
  await app!.click('Cancel');
  expect(fake.hearing()).toBe(0);
  expect(pressed()).toBe('false');

  // A message waiting out its pause is not sent either, and its words stay.
  await app!.type('#draft', '');
  await app!.click('Voice mode');
  await fake.hear('and the icons');
  await app!.click('Change and run again');
  expect(fake.hearing()).toBe(0);
  await wait(VOICE.pauseMs);
  expect(app!.frames()).not.toContainEqual(expect.objectContaining({ type: 'send' }));
  expect(draft()).toBe('and the icons');
});

it('adds nothing to a message the owner is posting by hand', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await fake.hear('run the checks');
  let posted!: () => void;
  app!.post.mockImplementationOnce(() => new Promise((resolve) => { posted = () => resolve({}); }));
  await app!.click('Send');
  await fake.hear('run the checks now');
  await act(async () => posted());
  expect(draft()).toBe('');
  await wait(VOICE.pauseMs);
  expect(app!.frames()).toEqual([{ type: 'send', text: 'run the checks' }]);
});

it('reads a finished answer without its code blocks and tables, and a tap stops it', async () => {
  const fake = await open();
  await app!.frame({ type: 'answer', text: 'An answer from before voice mode.' });
  await app!.click('Voice mode');
  await app!.frame({ type: 'start', text: 'Do it' });
  await app!.frame({ type: 'progress', text: 'Partial text' });
  await app!.frame({ type: 'plan', snapshot: { plan: { steps: ['A step'], completed: 0 } } });
  await app!.frame({ type: 'notice', text: 'A notice' });
  expect(fake.readings).toEqual([]);

  await app!.frame({ type: 'answer', text: [
    '## Result', 'The **fix** is in `src`.', '', '```js', 'run()', '```', '',
    '| file | state |', '|------|:-----:|', '| a.js | done |', '', '- See the [notes](https://example.test)',
  ].join('\n') });
  expect(fake.readings).toHaveLength(1);
  expect(fake.readings[0]).toMatchObject({ lang: 'en',
    parts: ['Result', 'The fix is in src.', 'Code block skipped.', 'Table skipped.', 'See the notes'] });

  await app!.click(reading);
  expect(fake.readings[0].live).toBe(false);
  expect(app!.button(reading)).toBeUndefined();
  expect(fake.hearing()).toBe(1);
});

it('stops reading when the owner talks, and never sends what was heard over the reading', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await app!.frame({ type: 'answer', text: 'The branch is merged.' });
  // The phone hearing its own reading is not the owner, nor is one half-heard word.
  await fake.hear('da');
  await fake.hear('the ranch is merged', true);
  await fake.end();
  expect(fake.readings[0].live).toBe(true);
  expect(draft()).toBe('');

  await fake.hear('hold on');
  expect(fake.readings[0].live).toBe(false);
  await fake.hear('hold on a second', true);
  expect(draft()).toBe('');
  await wait(VOICE.pauseMs);
  expect(app!.post).not.toHaveBeenCalled();
  await fake.hear('open the report');
  expect(draft()).toBe('open the report');
});

it('tells the owner’s words from the reading despite other word spacing', () => {
  expect(isInterruption('브랜치 병합 했습니다', '브랜치를 병합했습니다.', true)).toBe(false);
  expect(isInterruption('잠깐만', '브랜치를 병합했습니다.', true)).toBe(true);
});

it('listens again after a reply ends, and after a turn with nothing to read', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await app!.frame({ type: 'answer', text: 'Done.' });
  const during = fake.sessions.at(-1)!;
  await fake.finishReading();
  // What the mic caught of the reading is dropped with its session.
  expect(during.live).toBe(false);
  expect(fake.hearing()).toBe(1);

  await fake.hear('go on');
  await wait(VOICE.pauseMs);
  expect(fake.hearing()).toBe(0);
  await app!.frame({ type: 'start', text: 'go on' });
  await app!.frame({ type: 'answer', text: 'Request stopped.', error: true });
  expect(fake.readings).toHaveLength(1);
  expect(fake.hearing()).toBe(1);
});

it('indicates every listening session and stops when the page is hidden', async () => {
  const fake = await open();
  const agrees = (listening: boolean) => {
    expect(fake.hearing()).toBe(listening ? 1 : 0);
    expect(indicated()).toBe(listening);
  };
  agrees(false);
  await app!.click('Voice mode');
  agrees(true);
  await fake.hear('first request');
  agrees(true);
  await wait(VOICE.pauseMs);
  agrees(false);
  await app!.frame({ type: 'answer', text: 'A long reply.' });
  agrees(true);

  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  agrees(false);
  expect(pressed()).toBe('false');
  expect(fake.readings[0].live).toBe(false);

  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  agrees(false);
  await app!.click('Voice mode');
  await fake.hear('half a request');
  visibility.mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await wait(VOICE.pauseMs * 2);
  expect(app!.frames()).toEqual([{ type: 'send', text: 'first request' }]);
  expect(draft()).toBe('half a request');
});

it('is off in each conversation until turned on there, and ends when it leaves the screen', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await app!.click('Sketch');
  expect(fake.hearing()).toBe(0);
  await app!.click('Chat');
  expect(pressed()).toBe('false');

  await app!.click('Voice mode');
  await app!.open({ stream: 'lobby' });
  await wait(0);
  expect(fake.hearing()).toBe(0);
  const toggle = [...app!.host.querySelectorAll<HTMLButtonElement>('button[aria-label="Voice mode"]')].at(-1)!;
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await act(async () => toggle.click());
  await fake.hear('which project is failing');
  await wait(VOICE.pauseMs);
  expect(app!.post.mock.calls).toEqual([['/api/lobby/frame', { type: 'send', text: 'which project is failing' }]]);
});

it('ends voice mode when a run takes the composer’s place, so nothing listens unseen', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await fake.hear('change something');
  await app!.frame({ type: 'run', state: 'working' });
  expect(fake.hearing()).toBe(0);
  await wait(VOICE.pauseMs);
  await app!.frame({ type: 'run', state: 'ended' });
  expect(pressed()).toBe('false');
  // The words heard before the run stay in the composer, unsent.
  expect(draft()).toBe('change something');
  expect(app!.post).not.toHaveBeenCalledWith('/api/rooms/sample/frame', expect.objectContaining({ type: 'send' }));
});

it('says when it cannot listen', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await fake.end('no-speech');
  expect(fake.hearing()).toBe(1);
  await fake.end('not-allowed');
  expect(fake.hearing()).toBe(0);
  expect(pressed()).toBe('false');
  expect(middle().querySelector('[role="alert"]')!.textContent).toContain('microphone permission');
  await app!.click('Voice mode');
  expect(middle().querySelector('[role="alert"]')).toBeNull();
});

it.each([
  { supported: false, secure: true, reason: 'This browser has no speech recognition.' },
  { supported: true, secure: false, reason: 'Voice mode needs HTTPS.' },
])('disables the toggle with the reason: $reason', async ({ supported, secure, reason }) => {
  const fake = fakeSpeech();
  app = await mount({ speech: supported ? fake.speech : undefined });
  vi.stubGlobal('isSecureContext', secure);
  await app.open();
  const toggle = app.button('Voice mode') as HTMLButtonElement;
  expect(toggle.getAttribute('aria-disabled')).toBe('true');
  expect(middle().classList.contains('sr-only')).toBe(true);
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)!.textContent).toBe(reason);
  await app.click('Voice mode');
  // The press tells the reason and starts nothing.
  expect([middle().textContent, middle().classList.contains('sr-only')]).toEqual([reason, false]);
  expect(fake.sessions).toEqual([]);
});

it('keeps one mic icon beside Send and says what it does in one line above the field', async () => {
  const fake = await open();
  const toggle = app!.button('Voice mode')!;
  expect(toggle.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  expect(toggle.textContent).toBe('');
  expect(toggle.getAttribute('aria-describedby')).toBeNull();
  const shows = (text: string, element: 'status' | 'button' | 'alert') => {
    expect(tools()).toEqual(['Attach files', 'Voice mode', 'Send']);
    expect(app!.button('Voice mode')).toBe(toggle);
    expect(middle().children).toHaveLength(1);
    // It takes room only while it says something.
    expect(middle().classList.contains('sr-only')).toBe(!text);
    const line = middle().firstElementChild!;
    expect(line.textContent).toBe(text);
    expect(line.getAttribute('role') ?? line.tagName.toLowerCase()).toBe(element);
    expect(app!.host.querySelector('.voice-bar')).toBeNull();
  };

  shows('', 'status');
  await app!.click('Voice mode');
  expect(pressed()).toBe('true');
  shows('Listening', 'status');
  await fake.hear('check the build');
  shows(pausing, 'button');
  await app!.click(pausing);
  shows('Listening', 'status');
  await fake.hear('check the build');
  await wait(VOICE.pauseMs);
  shows('Waiting for the reply', 'status');
  await app!.frame({ type: 'start', text: 'check the build' });
  shows('Waiting for the reply', 'status');
  await app!.frame({ type: 'answer', text: 'It passed.' });
  shows(reading, 'button');
  await app!.click(reading);
  shows('Listening', 'status');
  await fake.end('not-allowed');
  shows('Could not listen. Check the microphone permission and try again.', 'alert');
  expect(app!.post).toHaveBeenCalledOnce();
});

it('cuts the line between the tools instead of wrapping it', () => {
  const theme = readFileSync('src/theme.css', 'utf8');
  // `truncate` is one line with an ellipsis: white-space: nowrap, overflow hidden, text-overflow.
  for (const selector of ['.tool-status', '.voice-status']) {
    expect(theme).toMatch(new RegExp(`^ *\\${selector} \\{ @apply [^;]*\\btruncate\\b`, 'm'));
  }
});

it('says in the settings that the speech service may process audio off the device', async () => {
  app = await mount();
  await openSettings(app, 'Screen');
  expect(app.host.querySelector('[aria-label="Voice mode"] p')!.textContent).toContain('process audio off this device');
});

it('posts nothing but the text frames of the messages', async () => {
  const fake = await open();
  await app!.click('Voice mode');
  await fake.hear('first request', true);
  await wait(VOICE.pauseMs);
  await app!.frame({ type: 'start', text: 'first request' });
  await app!.frame({ type: 'answer', text: 'Finished the first one.' });
  await fake.hear('wait stop', true);
  await fake.hear('second request', true);
  await wait(VOICE.pauseMs);
  expect(app!.post.mock.calls).toEqual([
    ['/api/rooms/sample/frame', { type: 'send', text: 'first request' }],
    ['/api/rooms/sample/frame', { type: 'send', text: 'second request' }],
  ]);
});

it('adapts the browser recognizer and synthesizer to the ports', () => {
  const recognitions: Recognition[] = [];
  class Recognition {
    lang = '';
    interimResults = false;
    onresult: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onend: (() => void) | null = null;
    start = vi.fn();
    abort = vi.fn();
    constructor() { recognitions.push(this); }
  }
  type Utterance = { text: string; lang: string; onend: (() => void) | null };
  const queued: Utterance[] = [];
  const synthesis = { speak: vi.fn((utterance: Utterance) => { queued.push(utterance); }), cancel: vi.fn() };
  const speech = browserSpeech({
    webkitSpeechRecognition: Recognition, speechSynthesis: synthesis,
    SpeechSynthesisUtterance: class { lang = ''; onend = null; text: string; constructor(text: string) { this.text = text; } },
  } as unknown as SpeechScope)!;

  const heard = vi.fn();
  const ended = vi.fn();
  const stop = speech.recognizer.listen('ko', { heard, ended });
  const [recognition] = recognitions;
  expect(recognition).toMatchObject({ lang: 'ko-KR', interimResults: true });
  expect(recognition.start).toHaveBeenCalledOnce();
  const result = (transcript: string, isFinal: boolean) => Object.assign([{ transcript }], { isFinal });
  recognition.onresult!({ results: [result('hello', true), result(' there', false)] });
  expect(heard).toHaveBeenLastCalledWith('hello there', false);
  recognition.onerror!({ error: 'no-speech' });
  recognition.onend!();
  expect(ended).toHaveBeenCalledWith('no-speech');
  stop();
  expect(recognition.abort).toHaveBeenCalledOnce();
  expect(recognition.onresult).toBeNull();

  const done = vi.fn();
  speech.speaker.speak(['one', 'two'], 'en', done);
  expect(queued.map(({ text, lang }) => [text, lang])).toEqual([['one', 'en-US'], ['two', 'en-US']]);
  queued[0].onend!();
  expect(done).not.toHaveBeenCalled();
  queued[1].onend!();
  expect(done).toHaveBeenCalledOnce();
  const stopReading = speech.speaker.speak(['three'], 'ko', done);
  stopReading();
  expect(queued[2].onend).toBeNull();
  expect(synthesis.cancel).toHaveBeenCalledTimes(3);

  expect(browserSpeech({})).toBeUndefined();
});
