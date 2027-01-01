// @vitest-environment node
// The fixture is written by hand from the contract: test/web-contract-omakase.test.mjs holds it to the contract's lists.
import { expect, it } from 'vitest';
import fixture from './__fixtures__/omakase.json';
import {
  mergeOmakaseRecord, omakaseAnswerPath, readOmakaseRecord, readOmakaseRefusal, readOmakaseRoom, readOmakaseSheet, readOmakaseStarted,
} from './omakase';

it('reads the record of each state with nothing left out', () => {
  for (const [name, record] of Object.entries(fixture.records)) {
    const read = readOmakaseRecord(record);
    // No screen reads the account or the effort of a participant.
    const participants = record.participants.map(({ id, tool, model }) => ({ id, tool, model }));
    expect(read, name).toMatchObject({ ...record, participants });
    expect(read?.participants.map(({ number }) => number), name).toEqual([1, 2]);
    expect([read?.messages.length, read?.ideas.length, read?.features.length], name)
      .toEqual([record.messages.length, record.ideas.length, record.features.length]);
  }
});

it('reads the room of each step, and none for an ordinary room', () => {
  for (const [step, room] of Object.entries(fixture.rooms)) expect(readOmakaseRoom(room), step).toEqual(room);
  expect(readOmakaseRoom(null)).toBeNull();
  expect(readOmakaseRoom(undefined)).toBeNull();
});

it('reads the sheet, the start and a refusal', () => {
  expect(readOmakaseSheet(fixture.sheet)).toEqual(fixture.sheet);
  expect(readOmakaseSheet({ ...fixture.sheet, atWork: undefined })?.atWork).toBe(0);
  expect(readOmakaseRefusal({ reason: 'working' })).toBeUndefined();
  expect(readOmakaseStarted(fixture.started)).toEqual(fixture.started);
  expect(readOmakaseRefusal(fixture.refusal)).toEqual(fixture.refusal);
  expect(readOmakaseRefusal({ reason: 'other' })).toBeUndefined();
});

it('keeps the text of a message that an event leaves out', () => {
  const before = readOmakaseRecord(fixture.records.discussing)!;
  const changed = readOmakaseRecord({
    ...fixture.records.discussing,
    messages: [{ ...fixture.records.discussing.messages[0], text: undefined }, fixture.records.discussing.messages[1]],
  })!;
  expect(changed.messages[0].text).toBe('');
  expect(mergeOmakaseRecord(before, changed)).toEqual(before);
});

it('names the path of each answer', () => {
  expect(omakaseAnswerPath('a b', 'go-on')).toBe('/api/rooms/a%20b/omakase/go-on');
});

it('keeps only a complete handover with five pairs of single lines, on snapshots and events', () => {
  const { asking } = fixture.records;
  const pair = { line: '한 줄', detail: 'A <detail>.' };
  const report = { what: pair, why: pair, value: pair, appeal: pair, audience: pair };
  const read = (value: unknown) => readOmakaseRecord({ ...asking, ask: { ...asking.ask, report: value } })!;
  const after = read(report);
  expect(after.ask?.report).toEqual(report);
  expect(mergeOmakaseRecord(read(null), after).ask?.report).toEqual(report);
  for (const bad of [undefined, null, { line: 'one' }, { ...pair, line: '  ' }, { ...pair, detail: 1 }, { ...pair, detail: 'a\nb' }]) {
    const ask = read({ ...report, appeal: bad }).ask;
    expect(ask?.report).toBeUndefined();
    expect(ask).toMatchObject(asking.ask);
  }
});

it('rejects incomplete differences or sight without losing the handover facts', () => {
  const { asking } = fixture.records;
  const answers = Object.fromEntries(['what', 'why', 'value', 'appeal', 'audience'].map(key => [key, { line: key, detail: key }]));
  for (const extra of [{ seen: false }, { differences: [] }, { seen: 1, differences: [] }, { seen: true, differences: null },
    { seen: true, differences: [{ line: 'One', why: ' ' }] }, { seen: false, differences: [{ line: 'Two\nlines', why: 'Reason' }] }]) {
    const ask = readOmakaseRecord({ ...asking, ask: { ...asking.ask, report: { ...answers, ...extra } } })!.ask;
    expect(ask?.report).toBeUndefined();
    expect(ask).toMatchObject(asking.ask);
  }
});
