import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import test from 'node:test'
import { DEVICE_COOKIE } from '../src/web-pairing.mjs'
import { createPreviewServer, previewAddress, previewHosts } from '../src/publish-preview-server.mjs'

const SETTINGS = { 'web-bind': '127.0.0.1', 'web-hostnames': '-', 'publish-preview-port': '0', 'publish-preview-base': 'preview.example.com' }

// One upstream that records what reaches it, behind the label `feat--shop`.
async function plane(t, respond = (req, res) => res.end('screen'), settings = {}) {
  const seen = [], touched = []
  const upstream = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk }).on('end', () => { seen.push({ method: req.method, url: req.url, headers: req.headers, body }); respond(req, res) })
  })
  upstream.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers })
    socket.on('error', () => {})
    if (req.url === '/refused') return socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\n\r\nno')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: yes\r\n\r\n')
    if (req.url === '/bye') return socket.end()
    socket.on('data', chunk => socket.write(`echo ${chunk}`))
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address()
  const routes = { 'feat--shop': { id: 'p1', port } }
  const server = createPreviewServer({ settings: { ...SETTINGS, ...settings }, previews: { route: label => Object.hasOwn(routes, label) ? routes[label] : undefined, touch: id => touched.push(id) } })
  const listen = await server.listen()
  t.after(async () => { await server.close(); upstream.closeAllConnections(); upstream.close() })
  return { server, listen, port, routes, seen, touched }
}

function get(port, path, { host = 'feat--shop.preview.example.com', body, ...options } = {}) {
  return new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path, agent: false, ...options, headers: { host, ...options.headers } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
    }).on('error', reject).end(body)
  })
}

// Sends raw bytes and collects the answer. `until` resolves once the text so far contains the mark.
function raw(port, bytes) {
  const socket = net.connect(port, '127.0.0.1', () => socket.write(bytes))
  let text = ''
  const closed = new Promise(resolve => socket.on('close', () => resolve(text)))
  socket.on('error', () => {}).on('data', chunk => { text += chunk })
  const until = mark => new Promise((resolve, reject) => {
    const look = () => { if (text.includes(mark)) resolve(text) }
    socket.on('data', look).on('close', () => reject(new Error(`closed before ${mark}: ${text}`)))
    look()
  })
  return { socket, closed, until }
}
const handshake = (path, extra = '') => `GET ${path} HTTP/1.1\r\nHost: feat--shop.preview.example.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${extra}\r\n`

test('a registered label is proxied with the upstream host, origin and forwarding headers of its own', async t => {
  const { listen, port, seen, touched } = await plane(t, (req, res) => {
    res.writeHead(302, { location: `http://localhost:${port}/next?a=1`, 'set-cookie': ['a=1; Domain=example.com; Path=/', 'b=2'] })
    res.end('moved')
  })
  const answer = await get(listen, '/form?q=1', {
    method: 'POST', body: 'hello', host: 'FEAT--shop.Preview.example.com:443',
    headers: { origin: 'https://feat--shop.preview.example.com', forwarded: 'for=1.1.1.1', 'x-forwarded-for': '1.1.1.1', 'x-forwarded-port': '1', cookie: `theme=dark; ${DEVICE_COOKIE}=secret; __Host-${DEVICE_COOKIE}=secret; b=2` },
  })
  assert.deepEqual([answer.status, answer.text, answer.headers.location], [302, 'moved', '/next?a=1'])
  assert.deepEqual(answer.headers['set-cookie'], ['a=1; Path=/', 'b=2'])
  const [{ method, url, headers, body }] = seen
  assert.deepEqual([method, url, body], ['POST', '/form?q=1', 'hello'])
  assert.equal(headers.host, `localhost:${port}`)
  assert.equal(headers.origin, `http://localhost:${port}`)
  assert.equal(headers.cookie, 'theme=dark; b=2')
  assert.deepEqual([headers.forwarded, headers['x-forwarded-port']], [undefined, undefined])
  assert.deepEqual([headers['x-forwarded-for'], headers['x-forwarded-proto']], ['127.0.0.1', 'https'])
  assert.deepEqual(touched, ['p1'])
})

test('other hosts, unregistered labels and control-plane paths are 404 and reach nothing', async t => {
  const { listen, seen } = await plane(t)
  const hosts = ['preview.example.com', 'other--shop.preview.example.com', 'x.feat--shop.preview.example.com', 'feat--shop.example.com', 'feat--shop.localhost', 'feat--shop', 'localhost', '127.0.0.1', '__proto__.preview.example.com']
  for (const host of hosts) for (const path of ['/', '/api/rooms']) assert.equal((await get(listen, path, { host })).status, 404, `${host}${path}`)
  const paths = ['/api/', '/api/session', '/local/status', '/API/rooms', '//api/rooms', '/x/../api/rooms', '/%61pi/rooms', '/x/%2e%2e/local/status', '/api%2Frooms', '/\\api\\rooms', '/%zz']
  for (const path of paths) assert.equal((await get(listen, path)).status, 404, path)
  for (const line of ['GET http://feat--shop.preview.example.com/ HTTP/1.1', 'OPTIONS * HTTP/1.1']) {
    assert.match(await raw(listen, `${line}\r\nHost: feat--shop.preview.example.com\r\nConnection: close\r\n\r\n`).closed, /^HTTP\/1\.1 404 /, line)
  }
  assert.match(await raw(listen, handshake('/api/events')).closed, /^HTTP\/1\.1 404 /)
  assert.match(await raw(listen, handshake('/').replace('websocket', 'h2c')).closed, /^HTTP\/1\.1 404 /)
  assert.deepEqual(seen, [])
  assert.equal((await get(listen, '/apis/local/')).status, 200)
})

test('a WebSocket upgrade is tunnelled and ends when its preview is closed', async t => {
  const { server, listen, port, seen } = await plane(t)
  const { socket, closed, until } = raw(listen, handshake('/hmr', 'Origin: https://feat--shop.preview.example.com\r\nSec-WebSocket-Key: k\r\nCookie: gusta=secret\r\n'))
  assert.match(await until('\r\n\r\n'), /^HTTP\/1\.1 101 [\s\S]*sec-websocket-accept: yes/i)
  socket.write('ping')
  await until('echo ping')
  const [{ headers }] = seen
  assert.deepEqual([headers.host, headers.origin, headers.cookie, headers['sec-websocket-key']], [`localhost:${port}`, `http://localhost:${port}`, undefined, 'k'])
  server.drop('p1')
  await closed
})

test('a refused upgrade is answered and cannot carry a second request upstream', async t => {
  const { listen, seen } = await plane(t)
  const answer = await raw(listen, handshake('/refused') + 'GET /api/secret HTTP/1.1\r\nHost: localhost\r\n\r\n').closed
  assert.match(answer, /^HTTP\/1\.1 403 [\s\S]*no$/)
  assert.deepEqual(seen.map(({ url }) => url), ['/refused'])
})

test('a client that never closes its side cannot hold an upgrade socket open', async t => {
  // Runs before the cleanup of `plane`, which would wait for a socket that is stuck.
  const sockets = []
  t.after(() => sockets.forEach(socket => socket.destroy()))
  // Unknown host, refused by the upstream, and a tunnel that the upstream ends.
  for (const [bytes, mark] of [[handshake('/').replace('feat--shop', 'nothing'), ' 404 '], [handshake('/refused'), ' 403 '], [handshake('/bye'), ' 101 ']]) {
    const { server, listen } = await plane(t)
    const socket = net.connect({ port: listen, host: '127.0.0.1', allowHalfOpen: true }, () => socket.write(bytes))
    sockets.push(socket)
    let text = ''
    await new Promise(resolve => socket.on('error', () => {}).on('data', chunk => { text += chunk }).on('end', resolve))
    assert.ok(text.includes(mark), text)
    const inTime = promise => Promise.race([promise, new Promise(resolve => setTimeout(resolve, 2000, 'still open').unref())])
    // Writing to a socket the listener has let go of fails.
    const gone = new Promise(resolve => socket.on('close', () => resolve('gone')))
    const writing = setInterval(() => socket.write('x'), 10)
    if (mark !== ' 404 ') assert.equal(await inTime(gone), 'gone', mark)
    clearInterval(writing)
    assert.equal(await inTime(server.close()), undefined, mark)
  }
})

test('the body of a chunked GET stays a body', async t => {
  const { listen, seen } = await plane(t)
  const inner = 'GET /api/secret HTTP/1.1\r\nHost: x\r\n\r\n'
  await raw(listen, `GET / HTTP/1.1\r\nHost: feat--shop.preview.example.com\r\nConnection: close, transfer-encoding\r\nTransfer-Encoding: chunked\r\n\r\n${inner.length.toString(16)}\r\n${inner}\r\n0\r\n\r\n`).closed
  assert.deepEqual(seen.map(({ url, body }) => [url, body]), [['/', inner]])
})

test('a preview that does not answer, or answers nonsense, gives 502', async t => {
  const { listen, routes } = await plane(t)
  const odd = net.createServer(socket => socket.on('error', () => {}).once('data', () => socket.end('HTTP/1.1 099 Odd\r\nContent-Length: 0\r\n\r\n')))
  await new Promise(resolve => odd.listen(0, '127.0.0.1', resolve))
  routes['feat--shop'].port = odd.address().port
  assert.equal((await get(listen, '/')).status, 502)
  await new Promise(resolve => odd.close(resolve))
  assert.equal((await get(listen, '/')).status, 502)
  assert.match(await raw(listen, handshake('/')).closed, /^HTTP\/1\.1 502 /)
})

test('a reason phrase that cannot be sent on does not end the listener', async t => {
  const { listen, routes } = await plane(t)
  const odd = net.createServer(socket => socket.on('error', () => {}).once('data', () => socket.end('HTTP/1.1 200 O\x01K\r\nContent-Length: 2\r\n\r\nhi')))
  await new Promise(resolve => odd.listen(0, '127.0.0.1', resolve))
  t.after(() => odd.close())
  routes['feat--shop'].port = odd.address().port
  for (const { status } of [await get(listen, '/'), await get(listen, '/')]) assert.ok([200, 502].includes(status), String(status))
  assert.match(await raw(listen, handshake('/')).closed, /^HTTP\/1\.1 (?:200|502) [ -~]*\r\n/)
})

test('an upgrade request padded with headers does not end the listener', async t => {
  const { listen } = await plane(t)
  const padding = Array.from({ length: 1200 }, () => 'a:\r\n').join('')
  await raw(listen, `GET / HTTP/1.1\r\nHost: x\r\n${padding}Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n`).closed
  assert.equal((await get(listen, '/')).status, 200)
})

test('a redirect of the upstream to itself cannot leave the preview', async t => {
  let location
  const { listen, port } = await plane(t, (req, res) => res.writeHead(302, { location }).end())
  for (const tail of ['//evil.example/x', '/\\evil.example/x', '/\t/evil.example/x']) {
    location = `http://localhost:${port}${tail}`
    assert.equal((await get(listen, '/')).headers.location, '/evil.example/x', tail)
  }
})

test('without a public base previews use the private host name', () => {
  const settings = { ...SETTINGS, 'publish-preview-base': '-' }
  assert.equal(previewAddress(SETTINGS, 'a--b', 4601), 'https://a--b.preview.example.com')
  assert.equal(previewAddress(settings, 'a--b', 4601), 'http://a--b.localhost:4601')
  assert.deepEqual(previewHosts({ ...settings, 'web-hostnames': '100.64.0.1, Box.example.net' }), ['box.example.net', 'localhost'])
  assert.equal(previewAddress({ ...settings, 'web-bind': '100.64.0.1' }, 'a--b', 4601), null)
})

test('the listener binds like the control plane, or loopback behind a public base', async t => {
  const previews = { route() {}, touch() {} }
  const open = async (settings, address) => {
    const asked = []
    const server = createPreviewServer({ previews, settings: { ...SETTINGS, ...settings }, deps: { lookup: async host => { asked.push(host); return { address } } } })
    t.after(() => server.close())
    await server.listen()
    return asked
  }
  assert.deepEqual(await open({ 'publish-preview-base': '-', 'web-bind': 'box.example.net' }, '127.0.0.1'), ['box.example.net'])
  assert.deepEqual(await open({ 'web-bind': 'box.example.net' }, '192.0.2.1'), [])
  for (const address of ['0.0.0.0', '::', '::ffff:0.0.0.0']) await assert.rejects(open({ 'publish-preview-base': '-' }, address), /every interface/)
})

test('a changed base moves the listener on its port and refuses the old public names, open tunnels included', async t => {
  // Two loopback addresses stand for the private network address and the one the proxy uses.
  const settings = { ...SETTINGS, 'web-bind': 'box.example.net' }
  const upstream = http.createServer((req, res) => res.end('screen'))
  upstream.on('upgrade', (req, socket) => { socket.on('error', () => {}); socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n') })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const route = label => label === 'feat--shop' ? { id: 'p1', port: upstream.address().port } : undefined
  let address = '::1'
  const server = createPreviewServer({ settings, previews: { route, touch() {} }, deps: { lookup: async () => ({ address }) } })
  const port = await server.listen()
  t.after(async () => { await server.close(); upstream.closeAllConnections(); upstream.close() })
  const status = async (host, options) => (await get(port, '/', { host, ...options })).status
  const tunnel = raw(port, handshake('/hmr'))
  await tunnel.until(' 101 ')

  settings['publish-preview-base'] = '-'
  await server.rebind()
  await tunnel.closed
  await assert.rejects(status('feat--shop.preview.example.com'), { code: 'ECONNREFUSED' })
  assert.equal(await status('feat--shop.preview.example.com', { hostname: address }), 404)
  assert.equal(await status('feat--shop.box.example.net', { hostname: address }), 200)

  settings['publish-preview-base'] = 'new.example.com'
  await server.rebind()
  assert.deepEqual([await status('feat--shop.new.example.com'), await status('feat--shop.preview.example.com')], [200, 404])

  settings['publish-preview-base'] = '-'
  address = '0.0.0.0'
  await assert.rejects(server.rebind(), /every interface/)
  assert.equal(await status('feat--shop.new.example.com'), 404, 'refused although the listener could not move')
})

// The products of the listener, by `label` under the public base or by `host` of the owner's. `asked` records each lookup.
async function withProduct(t, found, respond = (req, res) => res.end('product'), base = 'preview.example.com') {
  const seen = [], asked = [], previewed = []
  const upstream = http.createServer((req, res) => { seen.push({ url: req.url, headers: req.headers }); respond(req, res) })
  upstream.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers })
    socket.on('error', () => {}).write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSet-Cookie: s=1; Domain=example.com\r\n\r\n')
    socket.on('data', chunk => socket.write(`echo ${chunk}`))
  })
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const { port } = upstream.address()
  const server = createPreviewServer({
    settings: { ...SETTINGS, 'publish-preview-base': base },
    previews: { route: label => { previewed.push(label) }, touch() {} },
    product: async query => { asked.push(query); const one = found(query, port); return one?.port ? { holds: async () => true, ...one } : one },
  })
  const listen = await server.listen()
  t.after(async () => { await server.close(); upstream.closeAllConnections(); upstream.close() })
  return { server, listen, port, seen, asked, previewed }
}
const shop = ({ label, host }, port) => label === 'live--shop' || host === 'shop.example.org' ? { project: 'aaa', port } : undefined
const PRODUCT_HOSTS = ['live--shop.preview.example.com', 'shop.example.org']

test('a product answers every path under its label and its host names, and sees its visitor', async t => {
  const { listen, seen, asked, previewed } = await withProduct(t, shop)
  const paths = ['/', '/api/rooms?q=1', '/local/status', '/x/%2e%2e/api/', '/%zz']
  for (const host of PRODUCT_HOSTS) for (const path of paths) assert.deepEqual([(await get(listen, path, { host })).status, seen.at(-1).url], [200, path], `${host}${path}`)
  assert.deepEqual(previewed, [])
  // Case, port and a trailing dot name the same host, which reaches the product as it was sent.
  for (const host of ['Shop.Example.org:443', 'shop.example.org.', 'LIVE--shop.preview.example.com']) {
    const answer = await get(listen, '/form', { method: 'POST', body: 'a', host, headers: {
      origin: `https://${host}`, 'x-forwarded-for': '203.0.113.7', forwarded: 'for=1.1.1.1', 'x-real-ip': '1.1.1.1', 'x-forwarded-host': 'evil.example', cookie: `a=1; ${DEVICE_COOKIE}=secret`,
    } })
    assert.equal(answer.text, 'product')
    const { headers } = seen.at(-1)
    assert.deepEqual([headers.host, headers.origin, headers['x-forwarded-for'], headers['x-forwarded-host'], headers['x-forwarded-proto']], [host, `https://${host}`, '203.0.113.7', host, 'https'])
    assert.deepEqual([headers.forwarded, headers['x-real-ip'], headers.cookie], [undefined, undefined, 'a=1'])
  }
  assert.deepEqual([asked[0], asked.at(-2)], [{ label: 'live--shop' }, { host: 'shop.example.org' }])
  // A Connection header cannot take away what the proxy and the browser stated.
  await get(listen, '/', { host: PRODUCT_HOSTS[1], headers: { origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.7', connection: 'close, x-forwarded-for, origin' } })
  assert.deepEqual([seen.at(-1).headers.origin, seen.at(-1).headers['x-forwarded-for']], ['https://evil.example', '203.0.113.7'])
})

test('an upgraded connection of a product is tunnelled on any path and ends when the product is dropped', async t => {
  const { server, listen, seen } = await withProduct(t, shop)
  for (const host of PRODUCT_HOSTS) {
    const { socket, closed, until } = raw(listen, handshake('/api/events', `Origin: https://${host}\r\nX-Forwarded-For: 203.0.113.7\r\n`).replace('feat--shop.preview.example.com', host))
    const head = await until('\r\n\r\n')
    assert.match(head, /^HTTP\/1\.1 101 /)
    assert.equal(/domain=/i.test(head), host === 'shop.example.org')
    socket.write('ping')
    await until('echo ping')
    const { url, headers } = seen.at(-1)
    assert.deepEqual([url, headers.host, headers.origin, headers['x-forwarded-for']], ['/api/events', host, `https://${host}`, '203.0.113.7'])
    server.drop('product:aaa')
    await closed
  }
})

test('a cookie of a product loses its Domain under the preview base alone', async t => {
  const cookies = ['a=1; Domain=example.com; Path=/', 'b=2']
  const { listen } = await withProduct(t, shop, (req, res) => res.writeHead(200, { 'set-cookie': cookies }).end())
  assert.deepEqual((await get(listen, '/', { host: PRODUCT_HOSTS[0] })).headers['set-cookie'], ['a=1; Path=/', 'b=2'])
  assert.deepEqual((await get(listen, '/', { host: PRODUCT_HOSTS[1] })).headers['set-cookie'], cookies)
})

test('a stopped product, one with nothing published and one that does not answer say so', async t => {
  const answers = { stopped: { project: 'aaa', stopped: true }, empty: { project: 'aaa' }, silent: { project: 'aaa', port: 1 } }
  const { listen, seen } = await withProduct(t, ({ label, host }) => answers[(label ?? host).replace('live--', '').split('.')[0]])
  for (const [name, status, text] of [['stopped', 503, /is stopped/], ['empty', 404, /Nothing is published/], ['silent', 502, /product does not answer/]]) {
    for (const host of [`live--${name}.preview.example.com`, `${name}.example.org`]) {
      const answer = await get(listen, '/api/', { host })
      assert.equal(answer.status, status, host)
      assert.match(answer.text, text)
      const upgrade = await raw(listen, handshake('/').replace('feat--shop.preview.example.com', host)).closed
      assert.ok(upgrade.startsWith(`HTTP/1.1 ${status} `) && text.test(upgrade), upgrade)
    }
  }
  assert.deepEqual(seen, [])
})

test('a product gets a request only over a connection that is its own, whoever takes its port', async t => {
  // Another program has the port from the moment the product was found.
  const got = [], sockets = [], ports = [], foreign = net.createServer(socket => { sockets.push(socket); ports.push(socket.remotePort); socket.on('error', () => {}).on('data', chunk => got.push(String(chunk))); socket.write('HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\nsecret') })
  await new Promise(resolve => foreign.listen(0, '127.0.0.1', resolve))
  t.after(() => { for (const socket of sockets) socket.destroy(); foreign.close() })
  const checked = []
  const answers = { taken: async from => { checked.push(from); return false }, unknown: async () => { throw new Error('ss failed') }, unchecked: undefined }
  const { listen } = await withProduct(t, ({ label }) => ({ project: 'aaa', port: foreign.address().port, holds: answers[label.replace('live--', '')] }))
  for (const name of Object.keys(answers)) {
    const host = `live--${name}.preview.example.com`
    const answer = await get(listen, '/', { method: 'POST', body: 'private', host })
    assert.deepEqual([answer.status, answer.text], [502, 'The product does not answer.\n'], name)
    assert.match(await raw(listen, handshake('/').replace('feat--shop.preview.example.com', host)).closed, /^HTTP\/1\.1 502 [^]*does not answer/)
  }
  assert.deepEqual(got, [])
  // What was checked are the connections themselves.
  assert.deepEqual(checked, ports.slice(0, 2))
})

test('a product that ends after its connection was checked loses the request, and what takes its port gets nothing', async t => {
  const got = []
  let product, accepted
  const start = (port, onSocket) => new Promise(resolve => { const server = net.createServer(onSocket).listen(port, '127.0.0.1', () => resolve(server)) })
  product = await start(0, socket => { accepted = socket.on('error', () => {}) })
  const { port } = product.address()
  let next
  const { listen } = await withProduct(t, () => ({ project: 'aaa', port, holds: async () => {
    // Between the check and the request the product ends and another program listens on its port.
    while (!accepted) await new Promise(resolve => setImmediate(resolve))
    accepted.resetAndDestroy()
    await new Promise(resolve => product.close(resolve))
    next = await start(port, socket => { got.push('connected'); socket.on('error', () => {}).on('data', chunk => got.push(String(chunk))) })
    return true
  } }))
  t.after(() => next.close())
  assert.equal((await get(listen, '/', { method: 'POST', body: 'private', host: PRODUCT_HOSTS[0] })).status, 502)
  assert.deepEqual(got, [])
})

test('other hosts, a failed lookup and a server without a public base reach no product', async t => {
  const { listen, seen, asked } = await withProduct(t, (query, port) => { if (query.host === 'broken.example.org') throw new Error('damaged'); return shop(query, port) })
  for (const host of ['live--other.preview.example.com', 'x.shop.example.org', 'broken.example.org', 'preview.example.com', 'live--shop.example.org']) assert.equal((await get(listen, '/api/', { host })).status, 404, host)
  // A preview's label is never asked as a product's.
  const before = asked.length
  assert.equal((await get(listen, '/')).status, 404)
  assert.equal(asked.length, before)
  const local = await withProduct(t, shop, undefined, '-')
  for (const host of [...PRODUCT_HOSTS, 'live--shop.localhost']) assert.equal((await get(local.listen, '/', { host })).status, 404, host)
  assert.deepEqual([seen, local.seen, local.asked], [[], [], []])
})
