import { afterEach, expect, it } from 'vitest';
import { fitAboveKeyboard } from './keyboard';

const root = document.documentElement;
const page = 700;
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.innerHTML = '';
});

function open(place: 'shell' | 'sheet') {
  document.body.innerHTML = `<main class="shell"></main><div class="sheet"></div>`;
  const field = document.createElement('textarea');
  document.querySelector(`.${place}`)!.append(field);
  field.focus();
  Object.defineProperty(root, 'clientHeight', { configurable: true, value: page });
  const seen = Object.assign(new EventTarget(), { height: page, offsetTop: 0, scale: 1 });
  stop = fitAboveKeyboard({ visualViewport: seen as unknown as VisualViewport, document });
  return (change: Partial<typeof seen>) => {
    Object.assign(seen, change);
    seen.dispatchEvent(new Event('resize'));
    return [root.hasAttribute('data-keyboard'), root.style.getPropertyValue('--view-top'), root.style.getPropertyValue('--view-height')];
  };
}
const free = [false, '', ''];

it('gives the client what a keyboard over the page leaves, and the page again after it', () => {
  const change = open('shell');
  expect(change({ height: 400, offsetTop: 180 })).toEqual([true, '180px', '400px']);
  expect(change({ height: page, offsetTop: 0 })).toEqual(free);
  change({ height: 400 });
  stop!();
  expect(root.hasAttribute('data-keyboard')).toBe(false);
});

it('leaves the browser bars, a zoomed page and a field of a sheet alone', () => {
  expect(open('shell')({ height: page - 60 })).toEqual(free);
  expect(open('shell')({ height: 300, scale: 2 })).toEqual(free);
  expect(open('sheet')({ height: 400 })).toEqual(free);
});
