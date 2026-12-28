// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('does not use raw HTML rendering in application source', () => {
  const root = new URL('./', import.meta.url);
  const forbidden = ['dangerously', 'SetInnerHTML'].join('');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' });
  const matches = files.filter((file) =>
    /\.[jt]sx?$/.test(file) && readFileSync(new URL(file, root), 'utf8').includes(forbidden),
  );
  expect(matches).toEqual([]);
});

it('loads no font or stylesheet from another host', () => {
  const remote = [
    /url\(\s*['"]?(?:https?:)?\/\//i,
    /@import\s+(?:url\(\s*)?['"](?:https?:)?\/\//i,
    /<link\b[^>]*\bhref\s*=\s*[{'"`\s]*(?:https?:)?\/\//i,
    /\bimport\b[^;\n]*['"](?:https?:)?\/\/[^'"]*(?:\.css|font)/i,
  ];
  const client = new URL('../', import.meta.url);
  const files = [
    'index.html',
    ...['src', 'public'].flatMap((folder) => readdirSync(new URL(`${folder}/`, client), { recursive: true, encoding: 'utf8' })
      .map((file) => `${folder}/${file}`)),
  ].filter((file) => /\.(?:[jt]sx?|css|html|svg|json|webmanifest)$/.test(file) && !/\.spec\./.test(file));
  const matches = files.filter((file) => {
    const text = readFileSync(new URL(file, client), 'utf8');
    return remote.some((pattern) => pattern.test(text));
  });
  expect(matches).toEqual([]);
});

it('names font families in the theme file only', () => {
  const root = new URL('./', import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:[jt]sx?|css)$/.test(file) && !/\.spec\./.test(file) && file !== 'theme.css');
  const matches = files.filter((file) => /font-family|fontFamily|\bfont-\[/.test(readFileSync(new URL(file, root), 'utf8')));
  expect(matches).toEqual([]);
});

it('states text and control sizes in the theme file only', () => {
  const forbidden = [
    /\btext-(?:xs|sm|base|lg|[2-9]?xl)(?![\w-])/, // Tailwind's own text sizes
    /(?<![\w-])(?:min-|max-)?(?:h|w|size)-(?!0(?![\d.]))\d+(?:\.\d+)?(?![\w-])/, // the spacing scale; 0 is a flex shrink helper
    /-\[[^\]]*\d(?:px|rem)\b[^\]]*\]/, // arbitrary values
    /\bstyle=\{\{[^}]*\b(?:fontSize|lineHeight|(?:min|max)(?:Width|Height)|width|height)\b|\.style\.(?:fontSize|lineHeight|(?:min|max)(?:Width|Height)|width|height)\s*=(?!=)/,
  ];
  const root = new URL('./', import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:tsx?|css)$/.test(file) && !/\.spec\./.test(file) && file !== 'theme.css');
  const matches = files.filter((file) => {
    const text = readFileSync(new URL(file, root), 'utf8');
    return forbidden.some((pattern) => pattern.test(text));
  });
  expect(matches).toEqual([]);
});

it('keeps the owner screen renderer away from the store, the transport and stated colours', () => {
  const root = new URL('./owner/', import.meta.url);
  const files = readdirSync(root).filter((file) => /\.tsx?$/.test(file) && !/\.spec\./.test(file));
  expect(files).not.toEqual([]);
  const forbidden = /from '\.\.\/(?:app|api)\/|\b(?:fetch|EventSource|XMLHttpRequest|sendBeacon)\b|#[\da-f]{3,8}\b|\brgb\(|\bstyle=/i;
  expect(files.filter((file) => forbidden.test(readFileSync(new URL(file, root), 'utf8')))).toEqual([]);
});

it('keeps files out of the paths that the Node test runner of the root package picks up', () => {
  // The default patterns of `node --test`: it would run a helper there as a test, without this package's resolver.
  const picked = /(?:^|\/)test\/.*\.[cm]?[jt]s$|(?:^|\/)(?:test|test-[^/]*|[^/]*[.\-_]test)\.[cm]?[jt]s$/;
  const files = readdirSync(new URL('./', import.meta.url), { recursive: true, encoding: 'utf8' });
  expect(files.filter((file) => picked.test(file))).toEqual([]);
});
