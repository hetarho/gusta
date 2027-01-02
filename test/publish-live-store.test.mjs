import assert from 'node:assert/strict'
import nodeFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as storeModule from '../src/publish-live-store.mjs'

const { createLiveStore, LIVE, MASK } = storeModule

const DIR = path.resolve('/state/gusta/hyper/live')
const PROJECT = 'aaaaaaaaaaaa'
const fail = code => Object.assign(new Error(code), { code })

// Files by path. `cut` makes the next write stop half-way, as a full disk or a stopped server does.
function memoryFs() {
  const files = new Map(), folders = new Set()
  const under = folder => [...files.keys(), ...folders].filter(file => file.startsWith(folder + path.sep))
  return {
    files,
    cut: false,
    mkdirSync(folder, { mode }) { for (let at = folder; !folders.has(at) && at !== path.dirname(at); at = path.dirname(at)) folders.add(at); this.lastFolderMode = mode },
    readFileSync(file) { if (!files.has(file)) throw fail('ENOENT'); return files.get(file).text },
    writeFileSync(file, text, { flag, mode }) {
      if (flag === 'wx' && files.has(file)) throw fail('EEXIST')
      if (this.cut) { files.set(file, { text: text.slice(0, text.length / 2), mode }); throw fail('ENOSPC') }
      files.set(file, { text, mode })
    },
    renameSync(from, to) { if (!files.has(from)) throw fail('ENOENT'); files.set(to, files.get(from)); files.delete(from) },
    readdirSync(folder) {
      if (!folders.has(folder)) throw fail('ENOENT')
      return [...new Set(under(folder).map(file => file.slice(folder.length + 1).split(path.sep)[0]))]
    },
    rmSync(target, { recursive } = {}) {
      files.delete(target)
      if (!recursive) return
      for (const file of under(target)) { files.delete(file); folders.delete(file) }
      folders.delete(target)
    },
  }
}

function setUp() {
  const fs = memoryFs()
  return { fs, store: createLiveStore({ deps: { fs, dir: DIR } }) }
}

const version = (n, more = {}) => ({ id: `v${n}`, commit: `c${n}`.padEnd(40, '0'), worktree: `/srv/live/${PROJECT}/v${n}`, port: 4000 + n, serve: 'node server.js', ...more })
const record = () => ({
  build: 'npm ci && npm run build', serve: 'node server.js',
  versions: [version(1), version(2, { subject: 'Second', at: '2026-01-02T03:04:05.000Z' })],
  published: 'v2', stopped: true, hosts: ['shop.example.com', 'www.shop.example.com'],
})
const everyText = fs => [...fs.files].map(([file, { text }]) => file + text).join('\n')

test('LIVE holds the numbers of the hosted product', () => {
  assert.deepEqual(LIVE, { keep: 5, answerMs: 60000, restartLimit: 5, restartWindowMs: 600000, recordBytes: 262144, outputBytes: 1048576, namedValues: 50, namedTextChars: 200 })
})

test('a record is read back unchanged, also by a store created later', () => {
  const { fs, store } = setUp()
  assert.deepEqual(store.read(PROJECT), { build: null, serve: null, versions: [], published: null, stopped: false, hosts: [] })
  store.write(PROJECT, record())
  assert.deepEqual(store.read(PROJECT), record())
  assert.deepEqual(createLiveStore({ deps: { fs, dir: DIR } }).read(PROJECT), record())
  assert.deepEqual(store.projects(), [PROJECT])
  assert.equal(fs.files.get(path.join(DIR, PROJECT, 'record.json')).mode, 0o600)
})

test('a write that is cut leaves the earlier record whole', () => {
  const { fs, store } = setUp()
  store.write(PROJECT, record())
  fs.cut = true
  assert.throws(() => store.write(PROJECT, { ...record(), stopped: false, hosts: [] }), { code: 'ENOSPC' })
  fs.cut = false
  assert.deepEqual(store.read(PROJECT), record())
  assert.deepEqual([...fs.files.keys()], [path.join(DIR, PROJECT, 'record.json')])
  // The half-written file of a server that stopped at that moment is not in the way of the next write.
  fs.files.set(path.join(DIR, PROJECT, 'record.json.tmp'), { text: '{"build":', mode: 0o600 })
  store.write(PROJECT, { ...record(), stopped: false })
  assert.equal(store.read(PROJECT).stopped, false)
})

test('a record that does not hold together is refused and the earlier one stays', () => {
  const { store } = setUp()
  store.write(PROJECT, record())
  const wrong = [
    { ...record(), published: 'v9' },
    { ...record(), versions: [version(1), version(1)], published: 'v1' },
    { ...record(), versions: [version(1, { port: 0 })], published: null },
    { ...record(), versions: [version(1, { id: '../v1' })], published: null },
    { ...record(), versions: [version(1, { serve: undefined })], published: null },
    { ...record(), stopped: undefined },
    { ...record(), hosts: [1] },
    { ...record(), build: 1 },
  ]
  for (const next of wrong) assert.throws(() => store.write(PROJECT, next))
  assert.throws(() => store.read('../other'), /id of a project/)
  assert.deepEqual(store.read(PROJECT), record())
})

test('values are set, replaced and removed by name and the list has names only', () => {
  const { fs, store } = setUp()
  store.setValue(PROJECT, 'TOKEN', 'first-secret')
  store.setValue(PROJECT, 'API_URL', 'https://api.example.com')
  store.setValue(PROJECT, 'TOKEN', 'second-secret')
  assert.deepEqual(store.names(PROJECT), ['API_URL', 'TOKEN'])
  assert.doesNotMatch(everyText(fs), /first-secret/)
  assert.equal(store.removeValue(PROJECT, 'API_URL'), true)
  assert.equal(store.removeValue(PROJECT, 'API_URL'), false)
  assert.deepEqual(store.names(PROJECT), ['TOKEN'])
  assert.equal(fs.files.get(path.join(DIR, PROJECT, 'values.json')).mode, 0o600)
  assert.equal(fs.lastFolderMode, 0o700)
})

test('no exported function returns a value', () => {
  const { fs, store } = setUp()
  const secret = 'S3CRET-value'
  store.write(PROJECT, record())
  const returned = [
    store.setValue(PROJECT, 'TOKEN', secret), store.names(PROJECT), store.read(PROJECT), store.projects(), store.folder(PROJECT),
    store.copyValues(PROJECT, 'v2'), store.copyFile(PROJECT, 'v2'), store.copyIsCurrent(PROJECT, 'v2'),
    store.mask(PROJECT, `token=${secret}`), store.holdsSecret(PROJECT, `token=${secret}`), store.keep(PROJECT, version(3)), store.write(PROJECT, store.read(PROJECT)),
    store.setNeeds(PROJECT, [{ name: 'TOKEN', needed: true, about: 'The token' }]), store.needs(PROJECT),
    store.dropCopy(PROJECT, 'v1'), [...store.told(PROJECT)], store.setSecret(PROJECT, 'TOKEN'), store.undoValue(PROJECT, 'TOKEN', 'at'),
    store.chosenData(PROJECT), store.removeValue(PROJECT, 'TOKEN'), store.remove(PROJECT),
  ]
  assert.throws(() => store.setOpenValue(PROJECT, 'TOKEN', 'x', 0), error => !/S3CRET/.test(error.message))
  assert.doesNotMatch(JSON.stringify(returned), /S3CRET/)
  assert.deepEqual(Object.keys(store).sort(), [
    'chosenData', 'copyFile', 'copyIsCurrent', 'copyValues', 'dropCopy', 'folder', 'holdsSecret', 'keep', 'mask', 'names', 'needs', 'projects', 'read', 'remove', 'removeValue', 'setNeeds',
    'setOpenValue', 'setSecret', 'setValue', 'told', 'undoValue', 'write',
  ])
  assert.deepEqual(Object.keys(storeModule).sort(), ['LIVE', 'MASK', 'createLiveStore'])
  assert.equal(fs.files.size, 0)
})

// The one saved value that the server reads back, for the deletion of a project (ARCH-74).
test('the folder that the owner chose for the data is told to the server, also a secret one, and no other value', () => {
  const { store } = setUp()
  store.setValue(PROJECT, 'TOKEN', '/not/a/folder')
  assert.equal(store.chosenData(PROJECT), null)
  store.setValue(PROJECT, 'DATA_DIR', '/var/tea')
  assert.deepEqual(store.chosenData(PROJECT), { path: '/var/tea', open: false })
  store.setValue(PROJECT, 'DATA_DIR', '/var/tea', true)
  assert.deepEqual(store.chosenData(PROJECT), { path: '/var/tea', open: true })
  // A relative one lies in the product's checkout.
  store.setValue(PROJECT, 'DATA_DIR', 'data')
  assert.equal(store.chosenData(PROJECT), null)
})

test('a damaged values file is named without what it holds', () => {
  const { fs, store } = setUp()
  fs.files.set(path.join(DIR, PROJECT, 'values.json'), { text: 'S3CRET-value {', mode: 0o600 })
  for (const call of [() => store.names(PROJECT), () => store.setValue(PROJECT, 'A', 'b'), () => store.mask(PROJECT, 'text'), () => store.copyValues(PROJECT, 'v1')]) {
    assert.throws(call, error => /values\.json is damaged/.test(error.message) && !/S3CRET/.test(error.message))
  }
})

test('the copy of one version is an environment file that a later edit does not change', () => {
  const { fs, store } = setUp()
  store.setValue(PROJECT, 'TOKEN', 'one')
  store.setValue(PROJECT, 'QUOTED', 'a "b" \\ c $HOME #x')
  store.setValue(PROJECT, 'EMPTY', '')
  const file = store.copyValues(PROJECT, 'v1')
  assert.equal(file, path.join(DIR, PROJECT, 'env', 'v1.env'))
  assert.equal(file, store.copyFile(PROJECT, 'v1'))
  const copy = 'EMPTY=""\nQUOTED="a \\"b\\" \\\\ c $HOME #x"\nTOKEN="one"\n'
  assert.deepEqual(fs.files.get(file), { text: copy, mode: 0o600 })
  assert.equal(store.copyIsCurrent(PROJECT, 'v1'), true)
  assert.equal(store.copyIsCurrent(PROJECT, 'v2'), false)

  store.setValue(PROJECT, 'TOKEN', 'two')
  store.removeValue(PROJECT, 'QUOTED')
  assert.equal(fs.files.get(file).text, copy)
  assert.equal(store.copyIsCurrent(PROJECT, 'v1'), false)
  assert.equal(fs.files.get(store.copyValues(PROJECT, 'v2')).text, 'EMPTY=""\nTOKEN="two"\n')
  assert.equal(fs.files.get(file).text, copy)
  store.setValue(PROJECT, 'TOKEN', 'one')
  store.setValue(PROJECT, 'QUOTED', 'a "b" \\ c $HOME #x')
  assert.equal(store.copyIsCurrent(PROJECT, 'v1'), true)

  // A project without values still gives its version a file to name.
  assert.deepEqual(fs.files.get(store.copyValues('bbbbbbbbbbbb', 'v1')), { text: '', mode: 0o600 })
  assert.throws(() => store.copyValues(PROJECT, '../v1'), /id of a version/)
})

test('a value with a line break and a name that is no variable name are refused with a reason', () => {
  const { fs, store } = setUp()
  for (const value of ['a\nb', 'a\rb', 'a\0b']) {
    assert.throws(() => store.setValue(PROJECT, 'TOKEN', value), error => error.statusCode === 400 && /TOKEN has a line break/.test(error.message) && !error.message.includes(value))
  }
  for (const name of ['', '1A', 'A-B', 'A B', 'A=B', 'A\nB', 'É', undefined]) {
    assert.throws(() => store.setValue(PROJECT, name, 'value'), error => error.statusCode === 400 && /name of a value/.test(error.message))
  }
  assert.throws(() => store.setValue(PROJECT, 'TOKEN', 7), { statusCode: 400 })
  assert.equal(fs.files.size, 0)
  // A name that an object would take for its own machinery is a value like any other.
  store.setValue(PROJECT, '__proto__', 'inherited')
  assert.deepEqual(store.names(PROJECT), ['__proto__'])
  assert.equal(fs.files.get(store.copyValues(PROJECT, 'v1')).text, '__proto__="inherited"\n')
})

test('the mask replaces every saved value whatever its length', () => {
  const { store } = setUp()
  const text = 'a=1 key=abc long=abcdef dot=a.c|x again=abc'
  assert.equal(store.mask(PROJECT, text), text)
  store.setValue(PROJECT, 'EMPTY', '')
  assert.equal(store.mask(PROJECT, text), text)
  store.setValue(PROJECT, 'ONE', '1')
  store.setValue(PROJECT, 'KEY', 'abc')
  store.setValue(PROJECT, 'LONG', 'abcdef')
  store.setValue(PROJECT, 'DOT', 'a.c|x')
  assert.equal(store.mask(PROJECT, text), `a=${MASK} key=${MASK} long=${MASK} dot=${MASK} again=${MASK}`)
  assert.equal(store.mask(PROJECT, 'a text without them: abd, axc'), 'a text without them: abd, axc')
  assert.equal(store.mask(PROJECT, ''), '')
  // A value that is part of the mask does not break the mask of another one.
  store.setValue(PROJECT, 'PART', 'mask')
  assert.equal(store.mask(PROJECT, 'abc mask'), `${MASK} ${MASK}`)
})

test('the mask leaves no part of saved values that overlap in the text', () => {
  const { store } = setUp()
  store.setValue(PROJECT, 'ORIGIN', 'https://example.test')
  store.setValue(PROJECT, 'ENDPOINT', 'example.test/api/fake-credential')
  assert.equal(store.mask(PROJECT, 'at https://example.test/api/fake-credential now'), `at ${MASK} now`)
  assert.equal(store.mask(PROJECT, 'https://example.test, example.test/api/fake-credential'), `${MASK}, ${MASK}`)
  // A chain of three, one inside another, and one that overlaps itself.
  for (const [name, value] of [['A', 'one-two'], ['B', 'two-three'], ['C', 'three-four'], ['D', 'wo'], ['E', 'xyx']]) store.setValue(PROJECT, name, value)
  assert.equal(store.mask(PROJECT, '<one-two-three-four> <xyxyx>'), `<${MASK}> <${MASK}>`)
  // Values that only touch are masked one by one.
  assert.equal(store.mask(PROJECT, 'one-twoxyx'), MASK + MASK)
})

test('the mask covers a value escaped in a JSON string, whichever escapes its writer chose', () => {
  const { store } = setUp()
  const value = 'p"w\\d/é\t<9>'
  store.setValue(PROJECT, 'TOKEN', value)
  const line = JSON.stringify({ msg: `with ${value}.`, path: 'C:\\new' })
  assert.equal(store.mask(PROJECT, line), JSON.stringify({ msg: `with ${MASK}.`, path: 'C:\\new' }))
  // Other writers escape a slash, everything beyond ASCII, or the characters of HTML.
  for (const escaped of ['p\\"w\\\\d\\/é\\t<9>', 'p\\"w\\\\d/\\u00e9\\t<9>', 'p\\u0022w\\u005Cd/é\\u0009\\u003c9\\u003e']) {
    assert.equal(JSON.parse(`"${escaped}"`), value)
    assert.equal(store.mask(PROJECT, `{"a":"${escaped}","b":"${value}"}\n`), `{"a":"${MASK}","b":"${MASK}"}\n`)
  }
  // Escapes at both ends of a value go with it, and what is not an escape stays as it is.
  store.setValue(PROJECT, 'TOKEN', '"q\\')
  assert.equal(store.mask(PROJECT, JSON.stringify(['"q\\'])), `["${MASK}"]`)
  assert.equal(store.mask(PROJECT, '\\x \\u12 \\'), '\\x \\u12 \\')
})

test('the mask covers a value in JSON that is itself a string of other JSON', () => {
  const { store } = setUp()
  const value = 'p"w\\d/é\t<9>'
  store.setValue(PROJECT, 'TOKEN', value)
  const nested = (secret, levels) => {
    let text = `with ${secret}.`
    for (let level = 0; level < levels; level += 1) text = JSON.stringify({ level: 'info', path: 'C:\\new', msg: text })
    return text
  }
  for (const levels of [1, 2, 3, 6]) assert.equal(store.mask(PROJECT, `${nested(value, levels)}\n`), `${nested(MASK, levels)}\n`, `${levels} levels`)
  // One line may hold the value at several depths, and an outer writer may escape in its own way.
  assert.equal(store.mask(PROJECT, [0, 2, 1].map(levels => nested(value, levels)).join(' ')), [0, 2, 1].map(levels => nested(MASK, levels)).join(' '))
  const unicode = text => text.replace(/["\\]/g, found => `\\u00${found.charCodeAt().toString(16)}`)
  assert.equal(store.mask(PROJECT, `"${unicode(nested(value, 1))}"`), `"${unicode(nested(MASK, 1))}"`)
  // Escapes at both ends of a value go with it, and those around it stay.
  store.setValue(PROJECT, 'TOKEN', '"q\\')
  assert.equal(store.mask(PROJECT, JSON.stringify(JSON.stringify(['"q\\']))), JSON.stringify(JSON.stringify([MASK])))
})

test('the mask ends on a text whose every reading gives another escape', () => {
  const { store } = setUp()
  store.setValue(PROJECT, 'TOKEN', 's3cret')
  const chain = `\\${'u005c'.repeat(10_000)}`
  assert.equal(store.mask(PROJECT, `${chain} s3cret`), `${chain} ${MASK}`)
})

test('the mask takes a very large value beside a short one', () => {
  const { store } = setUp()
  const large = 'setting-(['.repeat(26_215)
  assert.ok(large.length > 262_144)
  store.setValue(PROJECT, 'LARGE', large)
  store.setValue(PROJECT, 'TOKEN', 'tk1')
  assert.equal(store.mask(PROJECT, 'unrelated text'), 'unrelated text')
  assert.equal(store.mask(PROJECT, `a ${large} b tk1 c`), `a ${MASK} b ${MASK} c`)
})

test('the mask covers a value that only the copy of a kept version still holds', () => {
  const { store } = setUp()
  store.setValue(PROJECT, 'TOKEN', 'old "quoted" \\ value')
  store.setValue(PROJECT, 'GONE', 'removed-later')
  store.copyValues(PROJECT, 'v1')
  store.setValue(PROJECT, 'TOKEN', 'new-value')
  store.removeValue(PROJECT, 'GONE')
  assert.equal(store.mask(PROJECT, 'old "quoted" \\ value, removed-later, new-value.'), `${MASK}, ${MASK}, ${MASK}.`)
  store.dropCopy(PROJECT, 'v1')
  assert.equal(store.mask(PROJECT, 'removed-later, new-value.'), `removed-later, ${MASK}.`)
})

test('keeping a version beyond LIVE.keep returns what dropped out, oldest first, and never the published one', () => {
  const { fs, store } = setUp()
  store.setValue(PROJECT, 'TOKEN', 'secret')
  store.write(PROJECT, { ...record(), versions: [], published: null })
  for (let n = 1; n <= LIVE.keep; n += 1) {
    store.copyValues(PROJECT, `v${n}`)
    assert.deepEqual(store.keep(PROJECT, version(n)), [])
  }
  assert.equal(store.read(PROJECT).published, `v${LIVE.keep}`)
  assert.deepEqual(store.read(PROJECT).versions, [1, 2, 3, 4, 5].map(n => version(n)))

  // A return to the oldest one: it is the newest and the published one from then on.
  assert.deepEqual(store.keep(PROJECT, version(1, { port: 4100 })), [])
  assert.deepEqual(store.read(PROJECT).versions.map(kept => kept.id), ['v2', 'v3', 'v4', 'v5', 'v1'])
  assert.equal(store.read(PROJECT).versions.at(-1).port, 4100)
  assert.equal(store.read(PROJECT).published, 'v1')

  assert.deepEqual(store.keep(PROJECT, version(6)), [version(2)])
  assert.equal(fs.files.has(store.copyFile(PROJECT, 'v2')), false)
  assert.equal(fs.files.has(path.join(DIR, PROJECT, 'env', 'v2.open.json')), false)
  assert.equal(fs.files.has(store.copyFile(PROJECT, 'v3')), true)

  // The published one is the oldest now and stays when versions are kept without being published.
  store.write(PROJECT, { ...store.read(PROJECT), published: 'v3' })
  assert.deepEqual(store.keep(PROJECT, version(7), { publish: false }), [version(4)])
  assert.deepEqual(store.keep(PROJECT, version(8), { publish: false }), [version(5)])
  const kept = store.read(PROJECT)
  assert.deepEqual(kept.versions.map(({ id }) => id), ['v3', 'v1', 'v6', 'v7', 'v8'])
  assert.equal(kept.published, 'v3')
  assert.deepEqual([kept.build, kept.serve, kept.stopped, kept.hosts], [record().build, record().serve, true, record().hosts])

  // More than one over the limit, as after a lowered limit: all of them, oldest first.
  store.write(PROJECT, { ...kept, versions: [...kept.versions, version(9), version(10)] })
  assert.deepEqual(store.keep(PROJECT, version(11)), [version(3), version(1, { port: 4100 }), version(6)])
  assert.throws(() => store.keep(PROJECT, version(12, { port: 'x' })), /needs its port/)
  assert.equal(store.read(PROJECT).versions.length, LIVE.keep)
})

test("removing a project's record removes its values file and every copy", () => {
  const { fs, store } = setUp()
  const other = 'bbbbbbbbbbbb'
  for (const project of [PROJECT, other]) {
    store.write(project, record())
    store.setValue(project, 'TOKEN', 'secret')
    store.copyValues(project, 'v1')
    store.copyValues(project, 'v2')
  }
  assert.deepEqual(store.projects(), [PROJECT, other])
  store.remove(PROJECT)
  assert.deepEqual([...fs.files.keys()].filter(file => file.includes(PROJECT)), [])
  assert.deepEqual(store.projects(), [other])
  assert.deepEqual(store.names(PROJECT), [])
  assert.equal(store.read(PROJECT).published, null)
  assert.equal(store.mask(PROJECT, 'secret'), 'secret')
  assert.deepEqual(store.names(other), ['TOKEN'])
  assert.equal(fs.files.size, 7)
  store.remove(PROJECT)
})

test('on a real disk the folder is under the state folder and the files are private', { skip: process.platform === 'win32' }, t => {
  const state = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'gusta-live-store-'))
  t.after(() => nodeFs.rmSync(state, { recursive: true, force: true }))
  const store = createLiveStore({ env: { XDG_STATE_HOME: state } })
  const folder = path.join(state, 'gusta/hyper/live', PROJECT)
  assert.equal(store.folder(PROJECT), folder)
  assert.deepEqual(store.projects(), [])
  assert.equal(store.mask(PROJECT, 'nothing saved'), 'nothing saved')

  store.write(PROJECT, record())
  store.setValue(PROJECT, 'TOKEN', 'secret')
  store.setValue(PROJECT, 'TOKEN', 'secret "two"')
  const copy = store.copyValues(PROJECT, 'v1')
  store.copyValues(PROJECT, 'v1')
  const mode = file => nodeFs.statSync(file).mode & 0o777
  assert.deepEqual([path.join(folder, 'record.json'), path.join(folder, 'values.json'), copy].map(mode), [0o600, 0o600, 0o600])
  assert.deepEqual([folder, path.dirname(copy)].map(mode), [0o700, 0o700])
  assert.equal(nodeFs.readFileSync(copy, 'utf8'), 'TOKEN="secret \\"two\\""\n')
  assert.deepEqual(nodeFs.readdirSync(folder).sort(), ['env', 'kinds.json', 'record.json', 'values.json'])
  assert.deepEqual(store.read(PROJECT), record())
  assert.equal(store.mask(PROJECT, 'it says secret "two"'), `it says ${MASK}`)
  assert.deepEqual(store.projects(), [PROJECT])

  store.remove(PROJECT)
  assert.equal(nodeFs.existsSync(folder), false)
  assert.deepEqual(store.projects(), [])
})

test('a version and the fields that change with it are kept in one write', () => {
  const { fs, store } = setUp()
  store.write(PROJECT, record())
  const changes = { build: 'make', serve: './serve', stopped: false }
  fs.cut = true
  assert.throws(() => store.keep(PROJECT, version(3), { changes }), { code: 'ENOSPC' })
  fs.cut = false
  assert.deepEqual(store.read(PROJECT), record())
  store.keep(PROJECT, version(3), { changes })
  assert.deepEqual(store.read(PROJECT), { ...record(), ...changes, versions: [...record().versions, version(3)], published: 'v3' })
})

const named = (name, more = {}) => ({ name, needed: true, open: false, about: `What ${name} is`, form: '', without: '', ...more })

test("a project's list of named values is kept whole, replaced whole and read by a store created later", () => {
  const { fs, store } = setUp()
  assert.deepEqual(store.needs(PROJECT), [])
  store.setValue(PROJECT, 'TOKEN', 'a-secret')
  const first = [named('TOKEN', { form: 'sk-…', without: 'No payment is taken.' }), named('API_URL', { needed: false })]
  // Texts are trimmed, and the two that may be empty may be left out.
  assert.deepEqual(store.setNeeds(PROJECT, [{ ...first[0], about: `  ${first[0].about}\n` }, { name: 'API_URL', needed: false, about: first[1].about }]), first)
  assert.deepEqual(createLiveStore({ deps: { fs, dir: DIR } }).needs(PROJECT), first)
  assert.equal(fs.files.get(path.join(DIR, PROJECT, 'needs.json')).mode, 0o600)
  const second = [named('DB_URL')]
  store.setNeeds(PROJECT, second)
  assert.deepEqual(createLiveStore({ deps: { fs, dir: DIR } }).needs(PROJECT), second)
  // A list is no saved value: the one of a name that left stays.
  assert.deepEqual(store.names(PROJECT), ['TOKEN'])
  store.setNeeds(PROJECT, [])
  assert.deepEqual([store.needs(PROJECT), store.names(PROJECT)], [[], ['TOKEN']])
  store.setNeeds(PROJECT, second)
  store.remove(PROJECT)
  assert.deepEqual([store.needs(PROJECT), fs.files.size], [[], 0])
})

test('a list of named values that breaks a limit is refused with the reason and the kept list stays', () => {
  const { store } = setUp()
  const kept = [named('TOKEN')]
  store.setNeeds(PROJECT, kept)
  const many = Array.from({ length: LIVE.namedValues + 1 }, (_, at) => named(`NAME_${at}`)), long = 'x'.repeat(LIVE.namedTextChars + 1)
  for (const [list, reason] of [
    [many, /names 50 values at most, and this list has 51/],
    [[named('A', { about: long })], /about of A is longer than 200 characters/],
    [[named('A', { form: long })], /form of A is longer than 200/],
    [[named('A', { without: long })], /without of A is longer than 200/],
    [[named('1ST')], /letters, digits and _ only/],
    [[named('WITH-DASH')], /letters, digits and _ only/],
    [[{ needed: true, about: 'x' }], /letters, digits and _ only/],
    [[named('A'), named('B'), named('A')], /A is named twice/],
    [[named('A', { about: '  ' })], /A needs about/],
    [[named('A', { needed: 'yes' })], /needed: true or false/],
    [[named('A', { open: 'yes' })], /open: true or false/],
    [[named('A', { form: 3 })], /form of A must be text/],
    [[null], /letters, digits and _ only/],
    [{ A: named('A') }, /are a list/],
    [undefined, /are a list/],
  ]) {
    assert.throws(() => store.setNeeds(PROJECT, list), error => error.statusCode === 400 && reason.test(error.message), String(reason))
    assert.deepEqual(store.needs(PROJECT), kept)
  }
  // The limits themselves are taken.
  const most = many.slice(1).map(entry => ({ ...entry, about: long.slice(1), form: ` ${long.slice(1)} ` }))
  assert.equal(store.setNeeds(PROJECT, most).length, LIVE.namedValues)
})

const kindsFile = path.join(DIR, PROJECT, 'kinds.json'), valuesFile = path.join(DIR, PROJECT, 'values.json')
const kindsOf = fs => JSON.parse(fs.files.get(kindsFile).text)
const stored = fs => JSON.parse(fs.files.get(valuesFile).text)

test('a value saved without a kind is secret, and a list that marks its name open leaves it secret', () => {
  const { fs, store } = setUp()
  fs.files.set(valuesFile, { text: '{"SITE_TITLE":"S3CRET-from-before"}\n', mode: 0o600 })
  store.setNeeds(PROJECT, [named('SITE_TITLE', { open: true }), named('MOTTO', { open: true }), named('MODE', { open: true })])
  assert.deepEqual([...store.told(PROJECT)], [['SITE_TITLE', { open: false }], ['MOTTO', { open: true }], ['MODE', { open: true }]])
  assert.equal(store.mask(PROJECT, 'S3CRET-from-before'), MASK)
  assert.throws(() => store.setOpenValue(PROJECT, 'SITE_TITLE', 'x', 0), { statusCode: 400, message: /SITE_TITLE is secret/ })
  // The owner's save without a kind keeps it secret, and on an empty name that the list marks open it is open.
  store.setValue(PROJECT, 'SITE_TITLE', 'S3CRET-anew')
  store.setValue(PROJECT, 'MOTTO', 'shown')
  store.setValue(PROJECT, 'UNLISTED', 'S3CRET-too')
  assert.deepEqual([store.told(PROJECT).get('SITE_TITLE'), store.told(PROJECT).get('MOTTO'), store.told(PROJECT).get('UNLISTED')],
    [{ open: false }, { open: true, value: 'shown' }, { open: false }])
  assert.deepEqual(kindsOf(fs), { SITE_TITLE: { kind: 'secret' }, MOTTO: { kind: 'open' }, UNLISTED: { kind: 'secret' } })
  // The file of the values keeps its form, which an older server reads.
  assert.deepEqual(stored(fs), { SITE_TITLE: 'S3CRET-anew', MOTTO: 'shown', UNLISTED: 'S3CRET-too' })
})

test('a name with a word of a credential or a value that holds one is refused as open, and the value is never quoted', () => {
  const { fs, store } = setUp()
  const refused = (name, reason) => error => error.statusCode === 400 && error.message.includes(`${name} cannot be open`) && reason.test(error.message)
  store.setNeeds(PROJECT, [named('PLAIN', { open: true })])
  const names = ['API_KEY', 'api_keys', 'Token', 'CLIENT_SECRET', 'PASSWORD', 'DB_PASSWD', 'DB_PASS', 'PWD', 'GPG_PASSPHRASE', 'CREDENTIAL', 'AWS_CREDENTIALS',
    'PRIVATE_PART', 'BASIC_AUTH', 'COOKIE_NAME', 'TLS_CERT', 'SIGNATURE', 'SALT', 'SENTRY_DSN', 'APIKEY', 'AUTHTOKEN', 'APPSECRET', 'DBPASSWORD', 'PUBLIC_KEY']
  for (const name of names) {
    for (const save of [() => store.setNeeds(PROJECT, [named('OK'), named(name, { open: true })]), () => store.setValue(PROJECT, name, 'plain', true),
      () => store.setOpenValue(PROJECT, name, 'plain', 0)]) assert.throws(save, refused(name, /word of a credential/), name)
  }
  const values = ['https://someone@example.com', 'postgres://someone:word@db:5432/app', 'redis://:word@cache:6379', 'sk-abcdefghij0123456789ABCD',
    'AKIAABCDEFGHIJKLMNOP', `ghp_${'0123456789'.repeat(4)}`, '-----BEGIN RSA PRIVATE KEY-----',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl', 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.']
  for (const value of values) {
    for (const save of [() => store.setValue(PROJECT, 'PLAIN', value, true), () => store.setValue(PROJECT, 'PLAIN', value), () => store.setOpenValue(PROJECT, 'PLAIN', value, 0)]) {
      assert.throws(save, error => refused('PLAIN', /holds a credential/)(error) && !error.message.includes(value), value)
    }
  }
  // Nothing changed: no value, no kind, and the list as before the refused ones.
  assert.deepEqual([store.names(PROJECT), fs.files.has(kindsFile), store.needs(PROJECT)], [[], false, [named('PLAIN', { open: true })]])
  for (const value of ['https://example.com/a@b', 'https://example.com?to=a@b.c', 'someone@example.com', 'mailto:someone@example.com', 'eyJ.two', '']) {
    store.setValue(PROJECT, 'PLAIN', value, true)
    assert.equal(store.told(PROJECT).get('PLAIN').value, value)
  }
  // As secret ones all of them are saved.
  for (const value of values) store.setValue(PROJECT, 'API_KEY', value)
  // A long run that could start a token at every place is read once.
  store.setValue(PROJECT, 'PLAIN', 'eyJ'.repeat(100_000))
})

test('a server that stops between the two writes never shows a secret value as open', () => {
  const { fs, store } = setUp()
  const write = fs.writeFileSync
  // The second file that is written from now on fails.
  const stopping = work => {
    let writes = 0
    fs.writeFileSync = function (...asked) { if (++writes === 2) throw fail('ENOSPC'); return write.apply(this, asked) }
    assert.throws(work, { code: 'ENOSPC' })
    fs.writeFileSync = write
  }
  store.setValue(PROJECT, 'TITLE', 'S3CRET-old')
  stopping(() => store.setValue(PROJECT, 'TITLE', 'Shop', true))
  assert.deepEqual([stored(fs).TITLE, store.told(PROJECT).get('TITLE')], ['Shop', { open: false }])
  store.setValue(PROJECT, 'TITLE', 'Shop', true)
  stopping(() => store.setValue(PROJECT, 'TITLE', 'S3CRET-new', false))
  assert.deepEqual([stored(fs).TITLE, store.told(PROJECT).get('TITLE')], ['Shop', { open: false }])
})

test('the mask leaves open values, and of a kept copy those that were open when it was taken', () => {
  const { fs, store } = setUp()
  const opened = path.join(DIR, PROJECT, 'env', 'v1.open.json')
  store.setValue(PROJECT, 'TITLE', 'shown-title', true)
  store.setValue(PROJECT, 'TOKEN', 'hidden-token')
  assert.equal(store.mask(PROJECT, 'shown-title hidden-token'), `shown-title ${MASK}`)
  store.copyValues(PROJECT, 'v1')
  assert.deepEqual([JSON.parse(fs.files.get(opened).text), fs.files.get(opened).mode], [{ open: ['TITLE'] }, 0o600])
  store.setValue(PROJECT, 'TITLE', 'next-title')
  store.setValue(PROJECT, 'TOKEN', 'next-token')
  assert.equal(store.mask(PROJECT, 'shown-title next-title hidden-token next-token'), `shown-title next-title ${MASK} ${MASK}`)
  // A secret value with the same text masks an open one.
  store.setValue(PROJECT, 'TOKEN', 'next-title')
  assert.equal(store.mask(PROJECT, 'shown-title next-title'), `shown-title ${MASK}`)
  // A copy from before the kinds has no list of open names beside it.
  fs.files.delete(opened)
  assert.equal(store.mask(PROJECT, 'shown-title'), MASK)
  store.copyValues(PROJECT, 'v1')
  store.dropCopy(PROJECT, 'v1')
  assert.deepEqual([...fs.files.keys()].filter(file => file.includes(`${path.sep}env${path.sep}`)), [])
})

test('a damaged kinds file is never read as empty', () => {
  const { fs, store } = setUp()
  store.setValue(PROJECT, 'A', 'S3CRET-a')
  for (const text of ['S3CRET {', '[]', '{"A":"open"}', '{"A":{"kind":"public"}}']) {
    fs.files.set(kindsFile, { text, mode: 0o600 })
    for (const call of [() => store.told(PROJECT), () => store.mask(PROJECT, 'text'), () => store.setValue(PROJECT, 'A', 'b'), () => store.setSecret(PROJECT, 'A'),
      () => store.setOpenValue(PROJECT, 'B', 'b', 0), () => store.undoValue(PROJECT, 'A', 'at'), () => store.removeValue(PROJECT, 'A'), () => store.copyValues(PROJECT, 'v1')]) {
      assert.throws(call, error => /kinds\.json is damaged/.test(error.message) && !/S3CRET/.test(error.message), text)
    }
  }
  assert.deepEqual(stored(fs), { A: 'S3CRET-a' })
})
