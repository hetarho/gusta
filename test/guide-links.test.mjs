import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = file => readFileSync(path.join(root, file), 'utf8')
const repo = JSON.parse(read('package.json')).repository.url.replace(/^git\+|\.git$/g, '')

function prose(text) {
  return text.replaceAll('\r\n', '\n').replace(/<!--[^]*?-->/g, '')
    .replace(/^ {0,3}(`{3,}|~{3,}).*\n[^]*?^ {0,3}\1[ \t]*$/gm, '')
    .replace(/<(pre|code)\b[^>]*>[^]*?<\/\1>/gi, '')
}

function anchors(text) {
  const ids = new Set()
  for (const [, heading] of prose(text).matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)) {
    const base = heading.replace(/<[^>]+>/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-')
    let id = base
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`
    ids.add(id)
  }
  return ids
}

function links(text) {
  const body = prose(text).replace(/(`+)[^\n]*?\1/g, '')
  return [
    ...Array.from(body.matchAll(/\]\(\s*<?([^\s)>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g), m => m[1]),
    ...Array.from(body.matchAll(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)/gm), m => m[1]),
    ...Array.from(body.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi), m => m[1]),
  ]
}

function target(source, url) {
  const [address, fragment] = url.split('#')
  const file = address.split('?')[0]
  if (file.startsWith(repo + '/blob/') || file.startsWith(repo + '/tree/')) {
    return [decodeURIComponent(file.slice(repo.length + 1).split('/').slice(2).join('/')), fragment]
  }
  if (file === repo && fragment) return ['README.md', fragment]
  if (source.startsWith('site/') || /^(?:[a-z][\w+.-]*:|\/)/i.test(file)) return null
  return [file ? path.posix.join(path.posix.dirname(source), decodeURIComponent(file)) : source, fragment]
}

test('guide links resolve to local files and GitHub heading anchors', () => {
  const sources = ['README.md', 'README.ko.md', 'CONTRIBUTING.md', 'vscode/README.md',
    ...readdirSync(path.join(root, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f),
    ...readdirSync(path.join(root, 'site'), { recursive: true }).filter(f => f.endsWith('.html'))
      .map(f => 'site/' + f.replaceAll(path.sep, '/'))]
  const broken = []
  const headings = new Map()
  for (const source of sources) {
    for (const url of links(read(source))) {
      const dest = target(source, url)
      if (!dest) continue
      const [file, fragment] = dest
      if (file.startsWith('../') || !statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) {
        broken.push(`${source} → ${url} (missing file)`)
      } else if (fragment) {
        if (!headings.has(file)) headings.set(file, anchors(read(file)))
        if (!headings.get(file).has(decodeURIComponent(fragment))) broken.push(`${source} → ${url} (missing heading)`)
      }
    }
  }
  assert.deepEqual(broken, [])
})

test('published CLI install headings lead to the Korean guide', () => {
  const cli = prose(read('docs/cli.md'))
  for (const title of ['직접 설치하기', '설치 위치']) {
    const section = cli.split(/^#{1,6} /m).find(s => s.startsWith(title + '\n'))
    assert.ok(section && links(section).some(url => url.split('#')[0] === 'install.ko.md'), title)
  }
})

test('ignore code and external links, preserve duplicated Korean headings and ignore the Git ref', () => {
  const sample = '# 첫 요청!\n```md\n# 첫 요청!\n[skip](missing)\n```\n## 첫 요청!\n`[skip](missing)`\n[go](#첫-요청-1)'
  assert.deepEqual([...anchors(sample)], ['첫-요청', '첫-요청-1'])
  assert.deepEqual(links(sample), ['#첫-요청-1'])
  assert.equal(target('README.md', 'mailto:author@example.org'), null)
  assert.equal(target('README.md', 'https://example.org/guide'), null)
  assert.deepEqual(target('site/index.html', repo + '/blob/next/docs/install.md#install'), ['docs/install.md', 'install'])
})
