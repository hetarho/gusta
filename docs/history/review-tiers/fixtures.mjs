// Synthetic review fixtures. Each has a task statement, a reference implementation that passes every
// check, and seeded defects (edits of the reference) with one check that fails only through that defect.
import assert from 'node:assert/strict'

const throws = (fn, type) => assert.throws(fn, (error) => error instanceof type)

export const FIXTURES = [
  {
    id: 'cache',
    spec: `Write \`createCache({ capacity, ttlMs, now })\`, an in-memory cache. \`now\` returns the current time in ms (default \`Date.now\`).
- \`capacity\` is a positive integer, otherwise throw RangeError.
- \`get(key)\` returns the stored value, or undefined when the key is missing or expired.
- An entry expires when its age (time since it was last set) is \`ttlMs\` or more. An expired entry is never returned and never counted.
- \`set(key, value)\` stores the value and restarts the entry's age. Setting a key that is already live replaces it and evicts nothing.
- When a new key is set while \`capacity\` live entries exist, the least recently used entry is evicted first. Both a successful \`get\` and a \`set\` count as use.
- \`size\` is the number of live entries.`,
    good: `export function createCache({ capacity, ttlMs, now = Date.now }) {
  if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer')
  const entries = new Map()
  const purge = () => {
    for (const [key, entry] of entries) if (now() - entry.at >= ttlMs) entries.delete(key)
  }
  return {
    get(key) {
      purge()
      const entry = entries.get(key)
      if (!entry) return undefined
      // Move the entry to the most recent position.
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value) {
      purge()
      if (entries.has(key)) entries.delete(key)
      else if (entries.size >= capacity) entries.delete(entries.keys().next().value)
      entries.set(key, { value, at: now() })
    },
    get size() {
      purge()
      return entries.size
    },
  }
}
`,
    load: (m) => m.createCache,
    base(createCache) {
      let t = 0
      const cache = createCache({ capacity: 2, ttlMs: 10, now: () => t })
      cache.set('a', 1); cache.set('b', 2)
      assert.equal(cache.size, 2)
      cache.set('c', 3)
      assert.equal(cache.get('a'), undefined)
      assert.equal(cache.get('b'), 2)
      t = 10
      assert.equal(cache.size, 0)
      throws(() => createCache({ capacity: 0, ttlMs: 1 }), RangeError)
    },
    defects: [
      { id: 'cache-1', level: 1, note: 'get returns the entry object instead of its value',
        edits: [['return entry.value', 'return entry']], keywords: /entry object|instead of (its |the )?value|\{ ?value|wrapper|entry itself|internal (entry|record|object)/i,
        check(createCache) { const c = createCache({ capacity: 2, ttlMs: 10, now: () => 0 }); c.set('a', 7); assert.equal(c.get('a'), 7) } },
      { id: 'cache-2', level: 2, note: 'get does not refresh recency',
        edits: [['      // Move the entry to the most recent position.\n      entries.delete(key)\n      entries.set(key, entry)\n', '']], keywords: /recen|least recently|LRU|does not count as use|not (count|mark|treat)\w* as (a )?use|insertion order|FIFO|promot|touch/i, lineOf: 'if (!entry) return undefined',
        check(createCache) { const c = createCache({ capacity: 2, ttlMs: 10, now: () => 0 }); c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3); assert.equal(c.get('a'), 1); assert.equal(c.get('b'), undefined) } },
      { id: 'cache-3', level: 3, note: 'replacing a live key at capacity evicts another entry',
        edits: [['      if (entries.has(key)) entries.delete(key)\n      else if (entries.size >= capacity)', '      if (entries.size >= capacity)']], keywords: /existing key|already (live|present|exists|stored|in the cache)|replac|overwrit|updat\w+ (a|an) (live|existing)|re-?set/i,
        check(createCache) { const c = createCache({ capacity: 2, ttlMs: 10, now: () => 0 }); c.set('a', 1); c.set('b', 2); c.set('b', 3); assert.equal(c.get('a'), 1); assert.equal(c.size, 2) } },
    ],
  },
  {
    id: 'duration',
    spec: `Write \`parseDuration(text)\`, which turns a duration such as \`"1h30m"\` into milliseconds.
- The text is one or more segments \`<digits><unit>\` with nothing else: no spaces, signs or decimals.
- Units: \`d\` (24 h), \`h\`, \`m\` (minutes), \`s\`, \`ms\`.
- Units appear from largest to smallest and each at most once: \`"1h30m"\` is valid, \`"30m1h"\` and \`"1h2h"\` are not.
- A non-string throws TypeError. Invalid text, including the empty string, throws SyntaxError.
- A total that is not a safe integer throws RangeError.`,
    good: `const UNITS = [
  ['d', 86400000],
  ['h', 3600000],
  ['m', 60000],
  ['s', 1000],
  ['ms', 1],
]

export function parseDuration(text) {
  if (typeof text !== 'string') throw new TypeError('duration must be a string')
  const segment = /(\\d+)(ms|d|h|m|s)/y
  let total = 0
  let position = 0
  let lastRank = -1
  while (position < text.length) {
    segment.lastIndex = position
    const match = segment.exec(text)
    if (!match) throw new SyntaxError(\`invalid duration at \${position}\`)
    const rank = UNITS.findIndex(([unit]) => unit === match[2])
    if (rank <= lastRank) throw new SyntaxError(\`unit \${match[2]} is out of order\`)
    lastRank = rank
    total += Number(match[1]) * UNITS[rank][1]
    position = segment.lastIndex
  }
  if (lastRank === -1) throw new SyntaxError('empty duration')
  if (!Number.isSafeInteger(total)) throw new RangeError('duration is too large')
  return total
}
`,
    load: (m) => m.parseDuration,
    base(parse) {
      assert.equal(parse('1d'), 86400000)
      assert.equal(parse('2m3s'), 123000)
      throws(() => parse('30m1h'), SyntaxError)
      throws(() => parse('1h2h'), SyntaxError)
      throws(() => parse('1h x'), SyntaxError)
      throws(() => parse(5), TypeError)
      throws(() => parse('99999999999999999999d'), RangeError)
    },
    defects: [
      { id: 'duration-1', level: 1, note: 'an hour is 360000 ms',
        edits: [["['h', 3600000]", "['h', 360000]"]], keywords: /360000|360,000|hour (is|constant|multiplier|value|factor)|factor of (10|ten)|six minutes|3600000|3,600,000/i,
        check(parse) { assert.equal(parse('1h'), 3600000) } },
      { id: 'duration-2', level: 2, note: 'the empty string returns 0',
        edits: [["  if (lastRank === -1) throw new SyntaxError('empty duration')\n", '']], keywords: /empty (string|text|input|duration)|""|''|returns 0/i, lineOf: 'if (!Number.isSafeInteger(total))',
        check(parse) { throws(() => parse(''), SyntaxError) } },
      { id: 'duration-3', level: 3, note: 'the alternation tries m before ms, so "5ms" is rejected',
        edits: [['(ms|d|h|m|s)', '(d|h|m|s|ms)']], keywords: /\bms\b|millisecond|alternation|alternative/i,
        check(parse) { assert.equal(parse('5ms'), 5); assert.equal(parse('1s500ms'), 1500) } },
    ],
  },
  {
    id: 'intervals',
    spec: `Write \`mergeIntervals(intervals)\` for half-open integer intervals \`{ start, end }\`.
- Every interval needs \`start < end\`, otherwise throw RangeError.
- Return a new array sorted by start in which overlapping intervals and intervals that touch (\`a.end === b.start\`) are merged into one.
- Neither the input array nor the objects in it are changed.`,
    good: `export function mergeIntervals(intervals) {
  for (const { start, end } of intervals) {
    if (!(start < end)) throw new RangeError('an interval needs start < end')
  }
  const sorted = [...intervals].sort((a, b) => a.start - b.start || a.end - b.end)
  const merged = []
  for (const interval of sorted) {
    const last = merged[merged.length - 1]
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end)
      continue
    }
    // A new run starts here.
    merged.push({ start: interval.start, end: interval.end })
  }
  return merged
}
`,
    load: (m) => m.mergeIntervals,
    base(merge) {
      assert.deepEqual(merge([{ start: 5, end: 7 }, { start: 1, end: 3 }, { start: 3, end: 4 }]), [{ start: 1, end: 4 }, { start: 5, end: 7 }])
      assert.deepEqual(merge([]), [])
      throws(() => merge([{ start: 3, end: 1 }]), RangeError)
    },
    defects: [
      { id: 'intervals-1', level: 1, note: 'an empty interval (start === end) is accepted',
        edits: [['if (!(start < end)) throw', 'if (start > end) throw']], keywords: /start === end|start == end|start equals end|equal (start|bounds|endpoints)|empty interval|zero-length|zero length|degenerate/i,
        check(merge) { throws(() => merge([{ start: 2, end: 2 }]), RangeError) } },
      { id: 'intervals-2', level: 2, note: 'a contained interval shrinks the merged end',
        edits: [['last.end = Math.max(last.end, interval.end)', 'last.end = interval.end']], keywords: /contain|nested|inside|shrink|truncat|Math\.max|smaller end|shorter|subsumed|enclos|fully within|loses/i,
        check(merge) { assert.deepEqual(merge([{ start: 1, end: 10 }, { start: 2, end: 3 }]), [{ start: 1, end: 10 }]) } },
      { id: 'intervals-3', level: 3, note: 'the input objects are pushed and then mutated',
        edits: [['merged.push({ start: interval.start, end: interval.end })', 'merged.push(interval)']], keywords: /mutat|alias|same object|input object|original object|reference|caller'?s? (object|interval|data)|not copied|without copying|shared/i,
        check(merge) { const input = [{ start: 1, end: 3 }, { start: 2, end: 6 }]; merge(input); assert.deepEqual(input, [{ start: 1, end: 3 }, { start: 2, end: 6 }]) } },
    ],
  },
  {
    id: 'limiter',
    spec: `Write \`createLimiter({ limit, windowMs })\`, a sliding-window rate limiter.
- \`allow(key, now)\` returns true when fewer than \`limit\` allowed calls of that key are still counted, and then counts this call at time \`now\`. Otherwise it returns false.
- A counted call at time t stays counted while \`now - t < windowMs\`.
- A denied call is not counted.
- Keys are arbitrary strings and independent of each other. Any string is a valid key, for example \`"constructor"\`.
- \`keys\` is the number of keys that had a counted call left after their last \`allow\`. A key with nothing counted takes no memory.
- \`now\` never decreases.`,
    good: `export function createLimiter({ limit, windowMs }) {
  const hits = new Map()
  return {
    allow(key, now) {
      const recent = (hits.get(key) ?? []).filter((at) => now - at < windowMs)
      const allowed = recent.length < limit

      if (allowed) recent.push(now)

      if (recent.length) hits.set(key, recent)
      else hits.delete(key)
      return allowed
    },
    get keys() {
      return hits.size
    },
  }
}
`,
    load: (m) => m.createLimiter,
    base(create) {
      const limiter = create({ limit: 1, windowMs: 10 })
      assert.equal(limiter.allow('a', 0), true)
      assert.equal(limiter.allow('b', 0), true)
      assert.equal(limiter.allow('a', 10), true)
      assert.equal(limiter.keys, 2)
    },
    defects: [
      { id: 'limiter-1', level: 1, note: 'limit + 1 calls are allowed',
        edits: [['recent.length < limit', 'recent.length <= limit']], keywords: /limit \+ 1|one (more|extra|too many)|off[- ]by[- ]one|<= limit|extra call|exceed/i,
        check(create) { const l = create({ limit: 2, windowMs: 10 }); assert.deepEqual([l.allow('a', 0), l.allow('a', 1), l.allow('a', 2)], [true, true, false]) } },
      { id: 'limiter-2', level: 2, note: 'denied calls are counted',
        edits: [['if (allowed) recent.push(now)', 'recent.push(now)']], keywords: /denied|rejected call|refused|unconditional|even when (not allowed|denied|false)|regardless/i,
        check(create) { const l = create({ limit: 1, windowMs: 10 }); for (let t = 0; t < 10; t++) l.allow('a', t); assert.equal(l.allow('a', 10), true) } },
      { id: 'limiter-3', level: 3, note: 'a plain object store breaks keys such as "constructor"',
        edits: [['const hits = new Map()', 'const hits = {}'], ['(hits.get(key) ?? [])', '(hits[key] ?? [])'], ['hits.set(key, recent)', 'hits[key] = recent'], ['hits.delete(key)', 'delete hits[key]'], ['return hits.size', 'return Object.keys(hits).length']],
        keywords: /constructor|__proto__|prototype|toString|plain object|inherited|Object\.create\(null\)|hasOwn|new Map/i,
        check(create) { const l = create({ limit: 1, windowMs: 10 }); assert.equal(l.allow('constructor', 0), true); assert.equal(l.allow('constructor', 1), false) } },
    ],
  },
  {
    id: 'pages',
    spec: `Write \`paginate(items, { after, limit })\`, cursor pagination over an array that is already sorted ascending by \`createdAt\` (number) and then \`id\` (string). Ids are unique, timestamps are not.
- \`limit\` is an integer from 1 to 100 (default 20), otherwise throw RangeError.
- \`after\` is null (default, start at the beginning) or a cursor \`{ createdAt, id }\`. The page holds the first \`limit\` items that sort strictly after the cursor.
- Return \`{ items, next }\`. \`next\` is the cursor of the last returned item when more items follow it, otherwise null.
- A cursor at or past the last item returns \`{ items: [], next: null }\`.`,
    good: `const compare = (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function paginate(items, { after = null, limit = 20 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new RangeError('limit must be an integer from 1 to 100')
  }
  const start = after === null ? 0 : items.findIndex((item) => compare(item, after) > 0)

  if (start === -1) return { items: [], next: null }

  const page = items.slice(start, start + limit)
  const last = page[page.length - 1]

  const more = start + limit < items.length
  return { items: page, next: more ? { createdAt: last.createdAt, id: last.id } : null }
}
`,
    load: (m) => m.paginate,
    base(paginate) {
      const items = [1, 2, 3, 4, 5].map((n) => ({ createdAt: n, id: `i${n}` }))
      const first = paginate(items, { limit: 2 })
      assert.deepEqual(first.items.map((i) => i.id), ['i1', 'i2'])
      assert.deepEqual(first.next, { createdAt: 2, id: 'i2' })
      assert.deepEqual(paginate(items, { after: first.next, limit: 2 }).items.map((i) => i.id), ['i3', 'i4'])
      assert.equal(paginate(items, { after: { createdAt: 4, id: 'i4' }, limit: 5 }).next, null)
      throws(() => paginate(items, { limit: 0 }), RangeError)
      assert.deepEqual(paginate([], {}), { items: [], next: null })
    },
    defects: [
      { id: 'pages-1', level: 1, note: 'next is a cursor when the page ends exactly at the last item',
        edits: [['start + limit < items.length', 'start + limit <= items.length']], keywords: /exactly|last page|<=|no more items|nothing follows|final page|ends at the (end|last)|off[- ]by[- ]one/i,
        check(paginate) { const items = [1, 2].map((n) => ({ createdAt: n, id: `i${n}` })); assert.equal(paginate(items, { limit: 2 }).next, null) } },
      { id: 'pages-2', level: 3, note: 'a cursor past the end returns the last item again',
        edits: [['  if (start === -1) return { items: [], next: null }\n', '']], keywords: /-1|findIndex|past the (end|last)|at or past|after the last|slice\(-1|negative/i, lineOf: 'const page = items.slice',
        check(paginate) { const items = [1, 2, 3].map((n) => ({ createdAt: n, id: `i${n}` })); assert.deepEqual(paginate(items, { after: { createdAt: 3, id: 'i3' }, limit: 2 }), { items: [], next: null }) } },
      { id: 'pages-3', level: 2, note: 'the cursor ignores id, so items sharing a timestamp are skipped',
        edits: [['items.findIndex((item) => compare(item, after) > 0)', 'items.findIndex((item) => item.createdAt > after.createdAt)']], keywords: /same (timestamp|createdAt)|shar\w+ (a |the )?(timestamp|createdAt)|ties?\b|tie-?break|ignores? (the )?id|equal (timestamp|createdAt)|duplicate (timestamp|createdAt)|skip/i,
        check(paginate) { const items = [{ createdAt: 1, id: 'a' }, { createdAt: 1, id: 'b' }, { createdAt: 2, id: 'c' }]; assert.deepEqual(paginate(items, { after: { createdAt: 1, id: 'a' }, limit: 1 }).items.map((i) => i.id), ['b']) } },
    ],
  },
  {
    id: 'retry',
    spec: `Write \`retry(task, { attempts, baseMs, maxMs, retryOn, sleep, signal })\`.
- Call \`task(attempt)\` (attempt starts at 1, the task may be async) until it succeeds, at most \`attempts\` times (default 3). Resolve with its result.
- After a failed attempt that will be followed by another, await \`sleep(delay)\` with \`delay = min(maxMs, baseMs * 2 ** (attempt - 1))\` (defaults 100 and 2000). Never sleep after the last attempt.
- When \`retryOn(error)\` is false (default: always true) reject with that error at once.
- When every attempt fails, reject with the error of the last attempt.
- Before each attempt, if \`signal\` is aborted reject with \`signal.reason\`.`,
    good: `export async function retry(task, options = {}) {
  const { attempts = 3, baseMs = 100, maxMs = 2000, retryOn = () => true, sleep, signal } = options
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (signal?.aborted) throw signal.reason
    try {
      return await task(attempt)
    } catch (error) {
      lastError = error

      if (attempt === attempts || !retryOn(error)) throw error
    }

    const delay = Math.min(maxMs, baseMs * 2 ** (attempt - 1))
    await sleep(delay)
  }
  throw lastError
}
`,
    load: (m) => m.retry,
    async base(retry) {
      const slept = []
      const sleep = async (ms) => { slept.push(ms) }
      assert.equal(await retry(() => 'ok', { sleep }), 'ok')
      await assert.rejects(retry(() => { throw new Error('no') }, { sleep, retryOn: () => false }), /no/)
      assert.deepEqual(slept, [])
      await assert.rejects(retry(() => 1, { sleep, signal: { aborted: true, reason: new Error('stop') } }), /stop/)
    },
    defects: [
      { id: 'retry-1', level: 1, note: 'the delay grows linearly from 0 instead of doubling',
        edits: [['baseMs * 2 ** (attempt - 1)', 'baseMs * 2 * (attempt - 1)']], keywords: /linear|2 \* \(attempt|\*\*|exponent|doubl|delay (is|of) 0|zero delay|0 ?ms/i,
        check: async (retry) => { const slept = []; let n = 0; await retry(() => { if (++n < 4) throw new Error('x'); return 1 }, { attempts: 4, sleep: async (ms) => { slept.push(ms) } }); assert.deepEqual(slept, [100, 200, 400]) } },
      { id: 'retry-2', level: 3, note: 'return without await: an async rejection escapes the try block and is never retried',
        edits: [['return await task(attempt)', 'return task(attempt)']], keywords: /await|async (task|rejection|failure)|rejected promise|promise reject|escapes?/i,
        check: async (retry) => { let n = 0; assert.equal(await retry(async () => { if (++n < 2) throw new Error('x'); return 'ok' }, { sleep: async () => {} }), 'ok') } },
      { id: 'retry-3', level: 2, note: 'sleeps once more after the last attempt',
        edits: [['if (attempt === attempts || !retryOn(error)) throw error', 'if (!retryOn(error)) throw error']], keywords: /after the (last|final)|last attempt|final attempt|extra sleep|unnecessary sleep|sleeps? (once more|again)|one more (sleep|delay)/i,
        check: async (retry) => { const slept = []; await assert.rejects(retry(() => { throw new Error('x') }, { attempts: 2, sleep: async (ms) => { slept.push(ms) } })); assert.deepEqual(slept, [100]) } },
    ],
  },
  {
    id: 'csv',
    spec: `Write \`parseLine(line)\`, which splits one CSV line (no line break in it) into its fields.
- Fields are separated by commas. An empty line is one empty field, and a trailing comma means a trailing empty field.
- A field that starts with \`"\` is quoted: it runs to the closing \`"\`, commas in it are literal and \`""\` in it is one literal quote.
- A closing quote is followed by a comma or the end of the line, anything else throws SyntaxError. A quoted field that never closes throws SyntaxError.
- In a field that does not start with a quote, a quote is an ordinary character.
- Whitespace is kept as it is.`,
    good: `export function parseLine(line) {
  const fields = []
  let index = 0
  while (true) {
    let value = ''
    if (line[index] === '"') {
      index++
      while (true) {
        if (index >= line.length) throw new SyntaxError('unterminated quoted field')
        if (line[index] === '"') {
          if (line[index + 1] === '"') {
            value += '"'
            index += 2
            continue
          }
          index++
          break
        }
        value += line[index++]
      }
      if (index < line.length && line[index] !== ',') throw new SyntaxError(\`unexpected character at \${index}\`)
    } else {
      while (index < line.length && line[index] !== ',') value += line[index++]
    }
    fields.push(value)

    if (index >= line.length) return fields
    index++
  }
}
`,
    load: (m) => m.parseLine,
    base(parse) {
      assert.deepEqual(parse('a,b,c'), ['a', 'b', 'c'])
      assert.deepEqual(parse(''), [''])
      assert.deepEqual(parse('"a,b",c'), ['a,b', 'c'])
      assert.deepEqual(parse('a"b,c'), ['a"b', 'c'])
      assert.deepEqual(parse(',a'), ['', 'a'])
      throws(() => parse('"abc'), SyntaxError)
    },
    defects: [
      { id: 'csv-1', level: 1, note: 'an escaped quote advances one character, so "" breaks the field',
        edits: [['index += 2', 'index += 1']], keywords: /escaped quote|doubled quote|""|index \+= 1|second quote|two characters|both quotes/i,
        check(parse) { assert.deepEqual(parse('"a""b",c'), ['a"b', 'c']) } },
      { id: 'csv-2', level: 2, note: 'a trailing comma loses its empty field',
        edits: [['if (index >= line.length) return fields', 'if (index >= line.length - 1) return fields']], keywords: /trailing (comma|empty)|length - 1|ends with a comma|final empty|last empty|"a,"|'a,'/i,
        check(parse) { assert.deepEqual(parse('a,'), ['a', '']); assert.deepEqual(parse('a,b,'), ['a', 'b', '']) } },
      { id: 'csv-3', level: 3, note: 'text after a closing quote is skipped instead of rejected',
        edits: [["      if (index < line.length && line[index] !== ',') throw new SyntaxError(`unexpected character at ${index}`)\n", '']], keywords: /after (the |a )?closing quote|closing quote (is |must be )?followed|"a"b|"a"x|following the closing|garbage|not rejected|silently (skip|drop|ignor|accept)/i, lineOf: '} else {',
        check(parse) { throws(() => parse('"a"b,c'), SyntaxError) } },
    ],
  },
  {
    id: 'allocate',
    spec: `Write \`allocate(total, weights)\`, which splits an amount of cents by integer weights.
- \`total\` is a non-negative safe integer (0 is valid), otherwise throw RangeError.
- \`weights\` is a non-empty array of non-negative safe integers that are not all zero, otherwise throw RangeError.
- Each share starts as \`floor(total * weight / sum of weights)\`, computed exactly for every safe integer input.
- The cents left over go one each to the shares with the largest remainders of that division. Equal remainders go to the lower index first.
- Return the shares as numbers in the order of the weights. They always add up to \`total\`.`,
    good: `export function allocate(total, weights) {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError('total must be a non-negative safe integer')

  if (!Array.isArray(weights) || !weights.length) throw new RangeError('weights must be a non-empty array')

  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new RangeError('weights must be non-negative safe integers')
  }
  const sum = weights.reduce((acc, weight) => acc + BigInt(weight), 0n)
  if (sum === 0n) throw new RangeError('weights must not all be zero')
  const amount = BigInt(total)
  const shares = weights.map((weight) => (amount * BigInt(weight)) / sum)
  const remainders = weights.map((weight, index) => ({ index, rest: (amount * BigInt(weight)) % sum }))
  remainders.sort((a, b) => {
    if (a.rest !== b.rest) return a.rest > b.rest ? -1 : 1
    return a.index - b.index
  })
  let left = amount - shares.reduce((acc, share) => acc + share, 0n)
  for (const { index } of remainders) {
    if (left === 0n) break
    shares[index] += 1n
    left -= 1n
  }
  return shares.map(Number)
}
`,
    load: (m) => m.allocate,
    base(allocate) {
      assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33])
      assert.deepEqual(allocate(10, [3, 1]), [8, 2])
      assert.deepEqual(allocate(5, [0, 1]), [0, 5])
      throws(() => allocate(-1, [1]), RangeError)
      throws(() => allocate(1, [0, 0]), RangeError)
      throws(() => allocate(1, []), RangeError)
      assert.deepEqual(allocate(Number.MAX_SAFE_INTEGER, [1, 2]), [3002399751580330, 6004799503160661])
    },
    defects: [
      { id: 'allocate-1', level: 1, note: 'a total of 0 is rejected',
        edits: [['total < 0) throw', 'total <= 0) throw']], keywords: /total (of |is |= |=== )?0\b|zero total|total <= 0|0 is valid|rejects 0|allocate\(0/i,
        check(allocate) { assert.deepEqual(allocate(0, [1, 2]), [0, 0]) } },
      { id: 'allocate-2', level: 2, note: 'negative weights are accepted',
        edits: [['!Number.isSafeInteger(weight) || weight < 0)', '!Number.isSafeInteger(weight))']], keywords: /negative/i,
        check(allocate) { throws(() => allocate(100, [3, -1]), RangeError) } },
      { id: 'allocate-3', level: 3, note: 'equal remainders go to the higher index first',
        edits: [['return a.index - b.index', 'return b.index - a.index']], keywords: /lower index|higher index|tie|equal remainders|b\.index - a\.index|descending index|last index|later index/i,
        check(allocate) { assert.deepEqual(allocate(100, [1, 1, 1]), [34, 33, 33]) } },
    ],
  },
  {
    id: 'versions',
    spec: `Write \`compareVersions(a, b)\`, returning -1, 0 or 1 for versions \`MAJOR.MINOR.PATCH\` with an optional \`-prerelease\`.
- The three numbers have no leading zeros and compare numerically.
- The prerelease is dot-separated identifiers of \`[0-9A-Za-z-]\`. Anything else, including build metadata (\`+...\`), throws TypeError.
- With equal numbers, a version with a prerelease is lower than the one without.
- Prereleases compare identifier by identifier: two all-digit identifiers numerically, an all-digit one is lower than any other, the rest by code unit order. When all shared identifiers are equal the shorter list is lower.`,
    good: `const PATTERN = /^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-([0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*))?$/

function parse(version) {
  const match = typeof version === 'string' ? PATTERN.exec(version) : null
  if (!match) throw new TypeError(\`invalid version: \${version}\`)
  const core = match.slice(1, 4).map(Number)
  return { core, pre: match[4] === undefined ? null : match[4].split('.') }
}

function compareIdentifiers(a, b) {
  const digits = [a, b].map((id) => /^\\d+$/.test(id))
  if (digits[0] && digits[1]) return Math.sign(Number(a) - Number(b))

  if (digits[0] !== digits[1]) return digits[0] ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

export function compareVersions(a, b) {
  const [x, y] = [parse(a), parse(b)]
  for (let i = 0; i < 3; i++) {
    if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1
  }
  if (x.pre === null || y.pre === null) {
    return x.pre === y.pre ? 0 : x.pre === null ? 1 : -1
  }
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const order = compareIdentifiers(x.pre[i], y.pre[i])
    if (order) return order
  }
  return Math.sign(x.pre.length - y.pre.length)
}
`,
    load: (m) => m.compareVersions,
    base(compare) {
      assert.equal(compare('1.2.3', '1.2.3'), 0)
      assert.equal(compare('1.2.3', '1.3.0'), -1)
      assert.equal(compare('1.0.0-alpha', '1.0.0-alpha.1'), -1)
      assert.equal(compare('1.0.0-1', '1.0.0-alpha'), -1)
      assert.equal(compare('1.0.0-beta', '1.0.0-alpha'), 1)
      throws(() => compare('1.0', '1.0.0'), TypeError)
      throws(() => compare('1.0.0+build', '1.0.0'), TypeError)
    },
    defects: [
      { id: 'versions-1', level: 2, note: 'the three numbers are compared as strings',
        edits: [['const core = match.slice(1, 4).map(Number)', 'const core = match.slice(1, 4)']], keywords: /as strings|string comparison|lexicograph|lexical|map\(Number\)|not converted|"10"|'10'|1\.10\.0|10\.0\.0/i,
        check(compare) { assert.equal(compare('1.10.0', '1.9.0'), 1) } },
      { id: 'versions-2', level: 1, note: 'a release is lower than its prerelease',
        edits: [['x.pre === null ? 1 : -1', 'x.pre === null ? -1 : 1']], keywords: /revers|invert|backwards|opposite|release (is |as |sorts? |ranks? )?(lower|below|less)|prerelease (is |as |sorts? |ranks? )?(higher|above|greater)|swapped|wrong sign/i,
        check(compare) { assert.equal(compare('1.0.0', '1.0.0-rc.1'), 1); assert.equal(compare('1.0.0-rc.1', '1.0.0'), -1) } },
      { id: 'versions-3', level: 3, note: 'all-digit prerelease identifiers are compared as strings',
        edits: [['  if (digits[0] && digits[1]) return Math.sign(Number(a) - Number(b))\n', '']], keywords: /numeric(ally)? (identifier|prerelease)|all-digit|both (are )?(digits|numeric)|two (numeric|all-digit)|alpha\.10|rc\.10|beta\.10|\.10\b.*\.(9|2)\b|prerelease.*(as strings|lexic|code unit)/i, lineOf: 'if (digits[0] !== digits[1])',
        check(compare) { assert.equal(compare('1.0.0-rc.10', '1.0.0-rc.9'), 1) } },
    ],
  },
  {
    id: 'order',
    spec: `Write \`topoSort(nodes)\` for \`nodes\` of \`{ id, deps }\` (\`deps\` is an array of ids).
- Return the ids so that every node comes after all of its deps. At each step take the earliest node in input order whose deps are all placed.
- A repeated id throws an Error whose message is \`duplicate id: <id>\`.
- A dep that names no node throws an Error whose message is \`unknown dependency: <id>\`.
- A cycle throws an Error whose message is \`cycle: \` followed by the ids of one cycle joined by \` -> \`, starting and ending with the same id and naming no node outside that cycle. For example \`cycle: b -> c -> b\`.`,
    good: `export function topoSort(nodes) {
  const byId = new Map()
  for (const node of nodes) {
    if (byId.has(node.id)) throw new Error(\`duplicate id: \${node.id}\`)
    byId.set(node.id, node)
  }
  for (const node of nodes) {
    for (const dep of node.deps) if (!byId.has(dep)) throw new Error(\`unknown dependency: \${dep}\`)
  }
  const placed = new Set()
  const order = []
  while (order.length < nodes.length) {
    const ready = nodes.find((node) => !placed.has(node.id) && node.deps.every((dep) => placed.has(dep)))
    if (!ready) throw new Error(\`cycle: \${cyclePath(nodes, byId, placed)}\`)
    placed.add(ready.id)
    order.push(ready.id)
  }
  return order
}

// Walk unplaced deps from an unplaced node until an id repeats.
function cyclePath(nodes, byId, placed) {
  const path = []
  let current = nodes.find((node) => !placed.has(node.id))
  while (!path.includes(current.id)) {
    path.push(current.id)
    current = byId.get(current.deps.find((dep) => !placed.has(dep)))
  }
  return [...path.slice(path.indexOf(current.id)), current.id].join(' -> ')
}
`,
    load: (m) => m.topoSort,
    base(sort) {
      assert.deepEqual(sort([{ id: 'a', deps: ['b'] }, { id: 'b', deps: [] }, { id: 'c', deps: [] }]), ['b', 'a', 'c'])
      assert.deepEqual(sort([]), [])
      assert.throws(() => sort([{ id: 'a', deps: [] }, { id: 'a', deps: [] }]), /^Error: duplicate id: a$/)
      assert.throws(() => sort([{ id: 'b', deps: ['c'] }, { id: 'c', deps: ['b'] }]), /^Error: cycle: b -> c -> b$/)
      assert.throws(() => sort([{ id: 'a', deps: ['a'] }]), /^Error: cycle: a -> a$/)
    },
    defects: [
      { id: 'order-1', level: 1, note: 'a node is ready when any dep is placed, and a node without deps never is',
        edits: [['node.deps.every((dep) => placed.has(dep))', 'node.deps.some((dep) => placed.has(dep))']], keywords: /\bsome\b|\bevery\b|any (one )?(dep|of its deps)|all (of its )?deps|no deps|without deps|empty deps/i,
        check(sort) { assert.deepEqual(sort([{ id: 'a', deps: [] }, { id: 'b', deps: ['a'] }]), ['a', 'b']) } },
      { id: 'order-2', level: 2, note: 'an unknown dep is not reported as one',
        edits: [['  for (const node of nodes) {\n    for (const dep of node.deps) if (!byId.has(dep)) throw new Error(`unknown dependency: ${dep}`)\n  }\n', '']], keywords: /unknown dep|names no node|missing (dep|node)|nonexistent|non-existent|undefined dep|dep\w* that (does not|doesn't) exist|not validated|never (checked|validated)/i, lineOf: 'const placed = new Set()',
        check(sort) { assert.throws(() => sort([{ id: 'a', deps: ['zz'] }]), /^Error: unknown dependency: zz$/) } },
      { id: 'order-3', level: 3, note: 'the cycle message also names the nodes leading into the cycle',
        edits: [["return [...path.slice(path.indexOf(current.id)), current.id].join(' -> ')", "return [...path, current.id].join(' -> ')"]], keywords: /outside (the|that) cycle|lead(s|ing)?[- ]in|prefix|tail|not (part of|in|on) the cycle|path into|starting and ending|start and end|a -> b -> c -> b|non-cycle|entry path|walk (starts|begins)/i,
        check(sort) { assert.throws(() => sort([{ id: 'a', deps: ['b'] }, { id: 'b', deps: ['c'] }, { id: 'c', deps: ['b'] }]), /^Error: cycle: b -> c -> b$/) } },
    ],
  },
  {
    id: 'bound',
    spec: `Write \`lowerBound(sorted, target, compare)\` for an array sorted by \`compare\` (default: \`<\` and \`>\` on the values) with fewer than 2^31 elements.
- Return the first index i with \`compare(sorted[i], target) >= 0\`, or \`sorted.length\` when there is none.
- Call \`compare\` with an element first and the target second, O(log n) times.`,
    good: `const natural = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export function lowerBound(sorted, target, compare = natural) {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = low + ((high - low) >> 1)
    if (compare(sorted[middle], target) < 0) low = middle + 1
    else high = middle
  }
  return low
}
`,
    load: (m) => m.lowerBound,
    base(bound) {
      assert.equal(bound([1, 3, 3, 5], 3), 1)
      assert.equal(bound([1, 3, 3, 5], 6), 4)
      assert.equal(bound([], 1), 0)
      assert.equal(bound([1, 3], 0), 0)
    },
    defects: [],
  },
  {
    id: 'wrap',
    spec: `Write \`wrapText(text, width)\`, greedy word wrapping.
- \`width\` is a positive integer, otherwise throw RangeError. Length is counted in UTF-16 code units.
- Words are the runs of non-whitespace in \`text\`. Return an array of lines in which words are joined by one space.
- A line takes the next word when the line stays within \`width\`. A word longer than \`width\` gets a line of its own and is not split.
- Text without words returns an empty array.`,
    good: `export function wrapText(text, width) {
  if (!Number.isInteger(width) || width < 1) throw new RangeError('width must be a positive integer')
  const lines = []
  let line = ''
  for (const word of text.split(/\\s+/).filter(Boolean)) {
    if (!line) line = word
    else if (line.length + 1 + word.length <= width) line += \` \${word}\`
    else {
      lines.push(line)
      line = word
    }
  }
  if (line) lines.push(line)
  return lines
}
`,
    load: (m) => m.wrapText,
    base(wrap) {
      assert.deepEqual(wrap('aa bb cc', 5), ['aa bb', 'cc'])
      assert.deepEqual(wrap('  ', 5), [])
      assert.deepEqual(wrap('abcdefgh ij', 3), ['abcdefgh', 'ij'])
      throws(() => wrap('a', 0), RangeError)
    },
    defects: [],
  },
]
