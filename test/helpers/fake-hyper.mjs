// Stands in for a running hyper orchestrator: a loopback server with the local preview route and the
// server file that callLocal reads. `open` holds the registered previews by kind and name.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { LOCAL_TOKEN_HEADER, serverFile } from '../../src/hyper-contract.mjs'

export async function fakeHyper(t) {
  const state = await mkdtemp(path.join(os.tmpdir(), 'gusta-fake-hyper-'))
  const env = { ...process.env, XDG_STATE_HOME: state }
  const open = new Map(), bodies = []
  let refusal = null
  const answer = (req, body) => {
    const url = new URL(req.url, 'http://local')
    if (url.pathname !== '/local/preview' || req.headers[LOCAL_TOKEN_HEADER] !== 'token') return [403, { error: 'refused' }]
    if (!body) return [200, [...open.values()].filter(({ project }) => project === url.searchParams.get('project'))]
    bodies.push(body)
    if (body.open) {
      if (refusal) return [409, { error: refusal }]
      const { kind, name } = body.open
      const preview = { id: `id-${name}`, url: `http://${name}.localhost`, ...body.open }
      open.set(`${kind} ${name}`, preview)
      return [200, preview]
    }
    if (body.close) {
      const found = [...open].filter(([, preview]) => Object.entries(body.close).every(([key, value]) => preview[key] === value))
      for (const [key] of found) open.delete(key)
      return [200, { closed: found.map(([, { id }]) => id) }]
    }
    return [204]
  }
  const server = http.createServer(async (req, res) => {
    const text = Buffer.concat(await req.toArray()).toString()
    const [status, value] = answer(req, text ? JSON.parse(text) : null)
    res.writeHead(status).end(value === undefined ? undefined : JSON.stringify(value))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(state, { recursive: true, force: true })
  })
  await mkdir(path.dirname(serverFile(env)), { recursive: true })
  await writeFile(serverFile(env), JSON.stringify({ control: { host: '127.0.0.1', port: server.address().port }, preview: { port: 1 }, localToken: 'token' }))
  return { env, open, bodies, refuse: (reason) => { refusal = reason } }
}
