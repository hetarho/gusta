import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const workflows = new URL('../.github/workflows/', import.meta.url)
const read = async (url) => (await readFile(url, 'utf8')).replaceAll('\r\n', '\n')
const text = await read(new URL('preview-proxy.yml', workflows))
const pin = JSON.parse(await read(new URL('../src/publish-proxy-artifact.json', import.meta.url)))

const triggers = (yaml) => yaml.match(/^on:[ \t]*\n((?:(?:[ \t].*)?\n)*)/m)?.[1].trimEnd()
const job = (name) => text.match(new RegExp(`^  ${name}:\\n((?:(?: {4}.*)?\\n)*)`, 'm'))[1]
const script = (step) => {
  const lines = text.slice(text.indexOf(`- name: ${step}\n`)).split('\n')
  const start = lines.findIndex((line) => line.trim() === 'run: |') + 1
  const end = lines.findIndex((line, index) => index >= start && line.trim() && !line.startsWith(' '.repeat(10)))
  return lines.slice(start, end < 0 ? undefined : end).map((line) => line.slice(10)).join('\n')
}

test('it starts on a release-branch push of the pin file and on a manual run only', () => {
  assert.equal(triggers(text), [
    '  push:', '    branches:', '      - main', '    paths:', '      - src/publish-proxy-artifact.json', '  workflow_dispatch:',
  ].join('\n'))
})

test('versions, the release tag and the asset names come from the pin file', () => {
  for (const value of [pin.caddy, pin.module, pin.moduleVersion, pin.go, pin.release, pin.assets.x64.name, pin.assets.arm64.name])
    assert.ok(!text.includes(value), `the workflow states ${value}`)
  for (const key of ['caddy', 'module', 'moduleVersion', 'go', 'release', 'assets.x64.name', 'assets.arm64.name'])
    assert.match(text, new RegExp(`pin\\.${key.replaceAll('.', '\\.')}\\b`))
  assert.match(text, /go-version: \$\{\{ steps\.pin\.outputs\.go \}\}/)
})

test('it builds two static reproducible Linux binaries and publishes four files, not as the latest release', () => {
  const build = job('build'), publish = job('publish')
  assert.match(build, /CGO_ENABLED: '0'/)
  assert.match(build, /for target in "amd64 \$X64" "arm64 \$ARM64"; do/)
  assert.match(build, /GOOS=linux GOARCH="\$goarch" go build -trimpath .*-buildid=/)
  assert.match(build, /go get "github\.com\/caddyserver\/caddy\/v2@\$CADDY" "\$MODULE@\$MODULE_VERSION"/)
  assert.doesNotMatch(build, /xcaddy (build|@)/)
  assert.match(build, /sha256sum "\$X64" "\$ARM64" > SHA256SUMS/)
  assert.match(build, /> "\$out\/LICENSES\.txt"/)
  assert.match(publish, /gh release create "\$RELEASE" "\$X64" "\$ARM64" SHA256SUMS LICENSES\.txt[\s\S]*--latest=false/)
  assert.match(publish, /RELEASE: \$\{\{ needs\.build\.outputs\.release \}\}/)
})

// Runs the publishing script of the workflow with a stand-in `gh` that records what it was asked to do.
async function publish(t, published) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gusta-preview-proxy-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'bin'))
  await mkdir(path.join(root, 'dist'))
  await writeFile(path.join(root, 'dist', 'SHA256SUMS'), 'aaaa  one\nbbbb  two\n')
  if (published !== undefined) await writeFile(path.join(root, 'release'), published)
  await writeFile(path.join(root, 'bin', 'gh'), `#!/bin/sh
echo "$2" >> "$STUB/calls"
case "$2" in
  view) test -f "$STUB/release" ;;
  download) while [ "$1" != --output ]; do shift; done; cp "$STUB/release" "$2" ;;
esac
`)
  await chmod(path.join(root, 'bin', 'gh'), 0o755)
  const env = {
    PATH: `${path.join(root, 'bin')}${path.delimiter}${process.env.PATH}`, STUB: root,
    RELEASE: 'some-release', X64: 'one', ARM64: 'two', GITHUB_REPOSITORY: 'owner/repo', GITHUB_SHA: 'abc',
  }
  const run = promisify(execFile)('bash', ['-c', script('Publish the release, or compare with the one that exists')], { cwd: root, env })
  const code = await run.then(() => 0, (error) => error.code)
  return { code, calls: (await readFile(path.join(root, 'calls'), 'utf8')).trim().split('\n') }
}

test('an existing release gets no upload and a different SHA-256 fails the run', { skip: process.platform === 'win32' }, async (t) => {
  assert.deepEqual(await publish(t), { code: 0, calls: ['view', 'create'] })
  assert.deepEqual(await publish(t, 'aaaa  one\nbbbb  two\n'), { code: 0, calls: ['view', 'download'] })
  assert.deepEqual(await publish(t, 'aaaa  one\ncccc  two\n'), { code: 1, calls: ['view', 'download'] })
})

test('only the publishing job can write, with the default token and no secret', () => {
  assert.match(text, /^permissions:\n  contents: read$/m)
  assert.equal(text.match(/:[ \t]*write(-all)?\b/g).length, 1)
  assert.match(job('publish'), /permissions:\n      contents: write\n/)
  assert.doesNotMatch(text, /secrets\b/)
  assert.deepEqual([...new Set(text.match(/\w*TOKEN:.*$/gm))], ['GH_TOKEN: ${{ github.token }}'])
})

test('no workflow starts on a release or a tag', async () => {
  const names = (await readdir(workflows)).filter((name) => /\.ya?ml$/.test(name))
  for (const name of ['ci.yml', 'release.yml', 'release-vscode.yml', 'publish-marketplace.yml', 'preview-proxy.yml'])
    assert.ok(names.includes(name), name)
  for (const name of names) {
    const on = triggers(await read(new URL(name, workflows)))
    assert.ok(on, `${name} has no readable trigger block`)
    assert.doesNotMatch(on, /^  (release|create):|^ +tags(-ignore)?:/m, name)
    // A push without a branch filter also starts on a tag.
    const push = on.match(/^  push:.*\n?((?:(?: {4}.*)?\n?)*)/m)
    if (push) assert.match(push[1], /^    branches(-ignore)?:/m, name)
  }
})
