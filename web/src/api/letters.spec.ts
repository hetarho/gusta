import { describe, expect, it } from 'vitest';
import { answerLetterPath, readLetters, settleLetterPresses, takeLettersPath, type LetterPresses } from './letters';

const letter = {
  id: 'l1', state: 'waiting', from: { project: 'one', name: 'One', conversation: 'c1' },
  to: { project: 'two', name: 'Two', conversation: 'c2', work: null }, what: 'Add it', why: 'Needed', done: 'It answers',
  parent: null, text: null, commit: null, at: '2026-01-02T00:00:00.000Z',
};

describe('readLetters', () => {
  it('keeps the known fields of both directions, oldest first, and drops what it cannot understand', () => {
    const older = { ...letter, id: 'l0', state: 'done', from: { project: null, name: 'Gone', conversation: null }, commit: 'abc', text: 'Done', at: '2026-01-01T00:00:00.000Z' };
    const read = readLetters({ letters: [letter, { ...letter, id: 'l2', state: 'later' }, null, older], stopped: [{ id: 'three', name: 'Three' }, {}] });
    const { parent: _, ...kept } = letter;
    expect(read?.letters).toEqual([expect.objectContaining({ id: 'l0', commit: 'abc', text: 'Done' }), kept]);
    expect(read?.letters[0].from).toEqual(older.from);
    expect(read?.stopped).toEqual([{ id: 'three', name: 'Three' }]);
  });

  it('takes no other answer for the letters', () => {
    expect(readLetters({ letters: [] })).toBeUndefined();
    expect(readLetters(null)).toBeUndefined();
  });
});

it('settles presses by what a read shows', () => {
  const press = { key: Symbol(), answer: 'allow', on: 'waiting' } as const;
  const before: LetterPresses = { taken: { ...press, state: 'taken' }, unsure: { ...press, state: 'unsure' }, gone: { ...press, state: 'sent' } };
  const presses: LetterPresses = { ...before, later: { ...press, state: 'taken' } };
  expect(settleLetterPresses(presses, before, (id) => id !== 'gone')).toEqual({
    unsure: { ...press, state: 'unheard' }, later: presses.later,
  });
});

it('names the routes of an answer and of a stop that is taken back', () => {
  expect(answerLetterPath('a b', 'l/1')).toBe('/api/rooms/a%20b/letters/l%2F1');
  expect(takeLettersPath('two', 'one')).toBe('/api/rooms/two/letters/stopped/one');
});
