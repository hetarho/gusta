// Longer fixtures: more code around each defect, defects that need a trace across functions.
import assert from 'node:assert/strict'
const throws = (fn, type) => assert.throws(fn, (error) => error instanceof type)
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const tick = () => new Promise((resolve) => setImmediate(resolve))

export const HARD = [
  {
    id: 'queue',
    spec: `Write \`createQueue({ concurrency })\`, which runs tasks with a concurrency limit.
- \`concurrency\` is a positive integer, otherwise throw RangeError.
- \`add(task, { priority })\` (default priority 0) returns \`{ id, promise }\`. \`task\` is a function that returns a value or a promise. At most \`concurrency\` tasks run at once.
- A waiting task with a higher priority starts first. Tasks of equal priority start in the order they were added.
- \`promise\` settles like the task. A task that throws synchronously rejects its promise: \`add\` itself never throws for it, and the queue keeps working.
- \`cancel(id)\` removes a task that has not started, rejects its promise with an Error whose message is \`cancelled\`, and returns true. For any other id it returns false.
- \`onIdle()\` returns a promise that resolves once no task is running and none is waiting (at once when that is already so).
- \`stats\` is \`{ running, queued }\`.`,
    good: `export function createQueue({ concurrency }) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be a positive integer')
  }
  const queued = []
  const idleWaiters = []
  let running = 0
  let nextId = 1

  function settleIdle() {
    if (running || queued.length) return
    for (const resolve of idleWaiters.splice(0)) resolve()
  }

  function finish() {
    running--
    pump()
    settleIdle()
  }

  function pump() {
    while (running < concurrency && queued.length) {
      const job = queued.shift()
      running++
      Promise.resolve()
        .then(() => job.task())
        .then(job.resolve, job.reject)
        .finally(finish)
    }
  }

  return {
    add(task, { priority = 0 } = {}) {
      const job = { id: nextId++, task, priority }
      const promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }))
      // Keep the waiting list ordered.
      let at = queued.length
      while (at > 0 && queued[at - 1].priority < priority) at--
      queued.splice(at, 0, job)
      pump()
      return { id: job.id, promise }
    },
    cancel(id) {
      const at = queued.findIndex((job) => job.id === id)
      if (at === -1) return false
      const [job] = queued.splice(at, 1)
      job.reject(new Error('cancelled'))
      return true
    },
    onIdle() {
      if (!running && !queued.length) return Promise.resolve()
      return new Promise((resolve) => idleWaiters.push(resolve))
    },
    get stats() {
      return { running, queued: queued.length }
    },
  }
}
`,
    load: (m) => m.createQueue,
    async base(create) {
      throws(() => create({ concurrency: 0 }), RangeError)
      const queue = create({ concurrency: 1 })
      const gate = deferred()
      const first = queue.add(() => gate.promise)
      const second = queue.add(() => 2, { priority: 1 })
      const third = queue.add(() => 3)
      assert.deepEqual(queue.stats, { running: 1, queued: 2 })
      assert.equal(queue.cancel(third.id), true)
      assert.equal(queue.cancel(first.id), false)
      await assert.rejects(third.promise, /cancelled/)
      gate.resolve(1)
      assert.equal(await first.promise, 1)
      assert.equal(await second.promise, 2)
      await queue.onIdle()
      assert.deepEqual(queue.stats, { running: 0, queued: 0 })
    },
    defects: [
      { id: 'queue-1', level: 2, note: 'tasks of equal priority start newest first',
        edits: [['queued[at - 1].priority < priority', 'queued[at - 1].priority <= priority']], keywords: /equal priority|same priority|FIFO|LIFO|add(ed)? order|insertion order|newest first|reverse order|<= priority|ahead of earlier/i,
        async check(create) { const q = create({ concurrency: 1 }); const gate = deferred(); const ran = []; q.add(() => gate.promise); q.add(() => ran.push('a')); q.add(() => ran.push('b')); q.add(() => ran.push('c'), { priority: 1 }); gate.resolve(); await q.onIdle(); assert.deepEqual(ran, ['c', 'a', 'b']) } },
      { id: 'queue-2', level: 3, note: 'a synchronous throw escapes add, leaks a running slot and never settles the promise',
        edits: [['      Promise.resolve()\n        .then(() => job.task())\n', '      Promise.resolve(job.task())\n']], keywords: /synchronous(ly)?|sync throw|throws? (before|outside|inside add)|escapes?|Promise\.resolve\(job\.task\(\)\)/i,
        async check(create) { const q = create({ concurrency: 1 }); let added; assert.doesNotThrow(() => { added = q.add(() => { throw new Error('boom') }) }); await assert.rejects(added.promise, /boom/); assert.equal(await q.add(() => 5).promise, 5) } },
      { id: 'queue-3', level: 3, note: 'onIdle resolves while tasks are still running',
        edits: [['if (running || queued.length) return', 'if (queued.length) return']], keywords: /still running|while (a |other |another |some )?tasks? (is|are) (still )?running|ignores? running|running (count|tasks?) (is|are) not|before (all|every|the other|the remaining) tasks? (finish|complete|settle)|resolves? (too )?early|prematurely/i,
        async check(create) { const q = create({ concurrency: 2 }); const a = deferred(), b = deferred(); q.add(() => a.promise); q.add(() => b.promise); let idle = false; q.onIdle().then(() => { idle = true }); a.resolve(); await tick(); assert.equal(idle, false); b.resolve(); await tick(); assert.equal(idle, true) } },
    ],
  },
  {
    id: 'ledger',
    spec: `Write \`createLedger()\`, a double-entry ledger in integer cents.
- \`post({ id, entries })\`: \`entries\` is an array of at least two \`{ account, amount }\` with a non-empty string account and a non-zero safe integer amount, otherwise throw TypeError. The amounts add up to 0, otherwise throw an Error with message \`unbalanced\`. A post that throws changes nothing.
- The first post of an id returns true. Posting the same id again with the same entries (same accounts and amounts in the same order) changes nothing and returns false. With different entries it throws an Error with message \`id reused\`.
- \`reverse(id, reversalId)\` posts the opposite entries under \`reversalId\`. It throws an Error with message \`unknown transaction\` for an unknown id, \`cannot reverse a reversal\` when \`id\` is itself a reversal, \`already reversed\` when \`id\` was reversed before, and \`id reused\` when \`reversalId\` is taken (checked in this order).
- \`balance(account)\` is the sum of the account's amounts, 0 for an unknown account.
- \`history(account)\` returns the account's \`{ id, amount }\` items in posting order. The caller may change the returned array and items without affecting the ledger.
- The ledger keeps its own copy of posted entries: later changes to the caller's array or objects do not affect it.`,
    good: `export function createLedger() {
  const transactions = new Map()
  const balances = new Map()
  const histories = new Map()

  function validate(entries) {
    if (!Array.isArray(entries) || entries.length < 2) {
      throw new TypeError('a transaction needs at least two entries')
    }
    let sum = 0
    for (const entry of entries) {
      if (typeof entry?.account !== 'string' || !entry.account) throw new TypeError('an entry needs an account')
      if (!Number.isSafeInteger(entry.amount) || entry.amount === 0) {
        throw new TypeError('an entry needs a non-zero integer amount')
      }
      sum += entry.amount
    }
    if (sum !== 0) throw new Error('unbalanced')
  }

  function same(a, b) {
    if (a.length !== b.length) return false
    return a.every((entry, index) => entry.account === b[index].account && entry.amount === b[index].amount)
  }

  function apply(id, entries, reverses) {
    const copy = entries.map(({ account, amount }) => ({ account, amount }))
    transactions.set(id, { entries: copy, reverses, reversedBy: null })
    for (const { account, amount } of copy) {
      balances.set(account, (balances.get(account) ?? 0) + amount)
      if (!histories.has(account)) histories.set(account, [])
      histories.get(account).push({ id, amount })
    }
  }

  return {
    post({ id, entries }) {
      validate(entries)
      const known = transactions.get(id)
      if (known) {
        if (!same(known.entries, entries)) throw new Error('id reused')
        return false
      }
      apply(id, entries, null)
      return true
    },
    reverse(id, reversalId) {
      const original = transactions.get(id)
      if (!original) throw new Error('unknown transaction')
      if (original.reverses !== null) throw new Error('cannot reverse a reversal')
      if (original.reversedBy !== null) throw new Error('already reversed')
      if (transactions.has(reversalId)) throw new Error('id reused')
      const opposite = original.entries.map(({ account, amount }) => ({ account, amount: -amount }))
      apply(reversalId, opposite, id)
      original.reversedBy = reversalId
    },
    balance(account) {
      return balances.get(account) ?? 0
    },
    history(account) {
      const items = histories.get(account) ?? []
      return items.map((item) => ({ ...item }))
    },
  }
}
`,
    load: (m) => m.createLedger,
    base(create) {
      const ledger = create()
      const entries = [{ account: 'cash', amount: 500 }, { account: 'sales', amount: -500 }]
      assert.equal(ledger.post({ id: 't1', entries }), true)
      assert.equal(ledger.post({ id: 't1', entries }), false)
      assert.equal(ledger.balance('cash'), 500)
      assert.equal(ledger.balance('none'), 0)
      throws(() => ledger.post({ id: 't2', entries: [{ account: 'cash', amount: 1 }] }), TypeError)
      assert.throws(() => ledger.post({ id: 't2', entries: [{ account: 'cash', amount: 1 }, { account: 'sales', amount: 1 }] }), /^Error: unbalanced$/)
      assert.throws(() => ledger.post({ id: 't1', entries: [{ account: 'cash', amount: 500 }, { account: 'fees', amount: -500 }] }), /^Error: id reused$/)
      ledger.reverse('t1', 'r1')
      assert.equal(ledger.balance('cash'), 0)
      assert.deepEqual(ledger.history('cash'), [{ id: 't1', amount: 500 }, { id: 'r1', amount: -500 }])
      assert.throws(() => ledger.reverse('r1', 'r2'), /^Error: cannot reverse a reversal$/)
      assert.throws(() => ledger.reverse('zz', 'r2'), /^Error: unknown transaction$/)
    },
    defects: [
      { id: 'ledger-1', level: 2, note: 'history hands out the internal array',
        edits: [['      return items.map((item) => ({ ...item }))', '      return items']], keywords: /internal (array|list|history|state)|same array|live array|by reference|not (a )?cop|without copying|caller (can|may|could) (mutate|change|corrupt)|mutat\w+ the returned|exposes/i,
        check(create) { const l = create(); l.post({ id: 't', entries: [{ account: 'a', amount: 1 }, { account: 'b', amount: -1 }] }); l.history('a').push({ id: 'x', amount: 9 }); l.history('a')[0].amount = 7; assert.deepEqual(l.history('a'), [{ id: 't', amount: 1 }]) } },
      { id: 'ledger-2', level: 2, note: 'a repeated id with other amounts is taken as the same post',
        edits: [['entry.account === b[index].account && entry.amount === b[index].amount)', 'entry.account === b[index].account)']], keywords: /amounts? (is|are) (not|never) compared|ignores? (the )?amounts?|different amounts?|only (the )?accounts?|compares? only|without comparing amounts?/i,
        check(create) { const l = create(); l.post({ id: 't', entries: [{ account: 'a', amount: 1 }, { account: 'b', amount: -1 }] }); assert.throws(() => l.post({ id: 't', entries: [{ account: 'a', amount: 2 }, { account: 'b', amount: -2 }] }), /^Error: id reused$/) } },
      { id: 'ledger-3', level: 3, note: 'reversedBy is never set, so a transaction can be reversed twice',
        edits: [['      original.reversedBy = reversalId\n', '']], keywords: /reversedBy|already reversed|reversed (twice|again|more than once|multiple times|repeatedly)|second reversal|double reversal|never (set|marked|recorded|updated)/i, lineOf: 'apply(reversalId, opposite, id)',
        check(create) { const l = create(); l.post({ id: 't', entries: [{ account: 'a', amount: 1 }, { account: 'b', amount: -1 }] }); l.reverse('t', 'r1'); assert.throws(() => l.reverse('t', 'r2'), /^Error: already reversed$/) } },
    ],
  },
  {
    id: 'router',
    spec: `Write \`createRouter()\` with \`add(pattern, handler)\` and \`match(path)\`.
- A pattern starts with \`/\` and its segments are separated by \`/\`. A segment is static text, \`:name\` (a parameter that matches exactly one non-empty segment) or \`*\` (only as the last segment: it matches all remaining segments, also none, and is captured as \`params['*']\`, the rest joined by \`/\`).
- \`add\` throws TypeError for a pattern that does not start with \`/\`, repeats a parameter name or has \`*\` before the last segment.
- A path must start with \`/\`. One trailing slash is ignored, so \`/a/\` equals \`/a\`. An empty segment anywhere else never matches a parameter.
- Captured values are percent-decoded. A path with a malformed escape in a captured value matches nothing through that route: \`match\` returns null for it and never throws.
- When several routes match, compare their segments from the left: at the first position where the kinds differ, static beats parameter and parameter beats \`*\`. Routes with the same kinds at every position are decided by add order: the earlier one wins.
- \`match\` returns \`{ handler, params }\` or null.`,
    good: `const STATIC = 0
const PARAM = 1
const REST = 2

function split(path) {
  const parts = path.split('/').slice(1)
  if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop()
  return parts
}

const kindOf = (segment) => (segment === '*' ? REST : segment.startsWith(':') ? PARAM : STATIC)

function decode(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return null
  }
}

function capture(route, parts) {
  const { segments, kinds } = route
  const open = kinds[kinds.length - 1] === REST
  if (open ? parts.length < segments.length - 1 : parts.length !== segments.length) return null
  const params = {}
  for (let i = 0; i < segments.length; i++) {
    if (kinds[i] === REST) {
      const rest = parts.slice(i).map(decode)
      if (rest.includes(null)) return null
      params['*'] = rest.join('/')
      continue
    }
    if (kinds[i] === STATIC) {
      if (segments[i] !== parts[i]) return null
      continue
    }
    if (parts[i] === '') return null
    const value = decode(parts[i])
    if (value === null) return null
    params[segments[i].slice(1)] = value
  }
  return params
}

// True when kinds a wins over kinds b.
function beats(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] < b[i]
  }
  return false
}

export function createRouter() {
  const routes = []
  return {
    add(pattern, handler) {
      if (typeof pattern !== 'string' || !pattern.startsWith('/')) throw new TypeError('a pattern starts with /')
      const segments = split(pattern)
      const kinds = segments.map(kindOf)
      const names = segments.filter((segment, index) => kinds[index] === PARAM)
      if (new Set(names).size !== names.length) throw new TypeError('a parameter name is repeated')
      if (kinds.slice(0, -1).includes(REST)) throw new TypeError('* must be the last segment')
      routes.push({ segments, kinds, handler })
    },
    match(path) {
      if (typeof path !== 'string' || !path.startsWith('/')) return null
      const parts = split(path)
      let best = null
      for (const route of routes) {
        const params = capture(route, parts)
        if (params === null) continue
        if (best === null || beats(route.kinds, best.route.kinds)) best = { route, params }
      }
      return best === null ? null : { handler: best.route.handler, params: best.params }
    },
  }
}
`,
    load: (m) => m.createRouter,
    base(create) {
      const router = create()
      router.add('/a/:x', 'param')
      router.add('/a/b', 'static')
      router.add('/files/*', 'rest')
      router.add('/', 'root')
      assert.equal(router.match('/a/b').handler, 'static')
      assert.deepEqual(router.match('/a/c%20d/'), { handler: 'param', params: { x: 'c d' } })
      assert.deepEqual(router.match('/files/x/y').params, { '*': 'x/y' })
      assert.deepEqual(router.match('/files').params, { '*': '' })
      assert.equal(router.match('/').handler, 'root')
      assert.equal(router.match('/nope/x/y'), null)
      assert.equal(router.match('a/b'), null)
      throws(() => router.add('/:a/:a', 1), TypeError)
      throws(() => router.add('/*/a', 1), TypeError)
    },
    defects: [
      { id: 'router-1', level: 2, note: 'a malformed escape in a parameter throws URIError out of match',
        edits: [['    const value = decode(parts[i])\n', '    const value = decodeURIComponent(parts[i])\n']], keywords: /malformed|URIError|invalid (escape|percent)|decodeURIComponent throws|bad escape|%E0|%ZZ|%zz|'%'|"%"/i,
        check(create) { const r = create(); r.add('/f/:name', 1); let result; assert.doesNotThrow(() => { result = r.match('/f/%E0%A4%A') }); assert.equal(result, null) } },
      { id: 'router-2', level: 3, note: 'among routes of the same kinds the later one wins',
        edits: [['    if (a[i] !== b[i]) return a[i] < b[i]\n  }\n  return false', '    if (a[i] !== b[i]) return a[i] < b[i]\n  }\n  return true']], lineOf: '  return true', keywords: /add order|earlier (one|route)|later (one|route)|registration order|first[- ]added|last[- ]added|same kinds|identical kinds|return true|tie/i,
        check(create) { const r = create(); r.add('/:a', 'first'); r.add('/:b', 'second'); assert.equal(r.match('/x').handler, 'first') } },
      { id: 'router-3', level: 3, note: 'a parameter matches an empty segment',
        edits: [["    if (parts[i] === '') return null\n", '']], keywords: /empty segment|empty (string|value|parameter)|non-empty|\/\/|double slash|consecutive slash/i, lineOf: 'const value = decodeURIComponent(parts[i])',
        check(create) { const r = create(); r.add('/users/:id/posts', 1); assert.equal(r.match('/users//posts'), null) } },
    ],
  },
]
