import { describe, expect, it } from 'vitest';
import { initialState } from './data';

describe('mock modes', () => {
  it('starts the empty mode without projects or rooms', () => {
    const state = initialState('empty');
    expect(state.projects).toEqual([]);
    expect(state.rooms).toEqual({});
    expect(state.lobby).toEqual({ messages: [], notices: [] });
  });
});
