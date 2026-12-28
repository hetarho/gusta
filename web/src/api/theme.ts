// The owner's theme (HYPER-15): one choice on the server. theme.css keeps the colours of each name.
import contract from '@contract';

export type Theme = string;
export const THEMES: { names: readonly Theme[]; default: Theme } = contract.themes;
/** Where the last theme read is kept, so that a reload draws it first (public/theme.js reads it too). */
export const THEME_KEY = 'hyper:theme';

export const asTheme = (value: unknown): Theme | undefined => THEMES.names.find((name) => name === value);
/** `GET` and `POST /api/theme` and the `theme` event all carry {theme}. */
export const readTheme = (data: unknown) => asTheme((data as { theme?: unknown } | null | undefined)?.theme);

/** Names the theme on the root element and repeats its surface for the browser bar. */
export function applyTheme(theme: Theme, page: Document = document) {
  page.documentElement.dataset.theme = theme;
  const surface = getComputedStyle(page.documentElement).getPropertyValue('--color-panel').trim();
  if (surface) page.querySelector('meta[name="theme-color"]')?.setAttribute('content', surface);
}
