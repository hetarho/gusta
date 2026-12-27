import http from 'node:http'
import path from 'node:path'
import { readFile, access } from 'node:fs/promises'
import { atomicJSON, processAlive } from './loop-control.mjs'

// The compare hub: one local page with every variant side by side, where the person leaves notes
// and marks a choice. It only records; keeping a variant stays `vibe ab keep` by the session.

// The screen a variant opens at: its port plus the URL path its session named (old runs: root).
export function viewPath(value) {
  const text = String(value ?? '').trim()
  if (/^https?:\/\//i.test(text)) {
    try { const url = new URL(text); return viewPath(`${url.pathname}${url.search}${url.hash}`) } catch { return '' }
  }
  if (!text || text === '/' || /\s/.test(text)) return ''
  return text.startsWith('/') ? text : `/${text}`
}
export const urlOf = (variant) => `http://${variant.server?.host === '::1' ? '[::1]' : variant.server?.host === '127.0.0.1' ? '127.0.0.1' : 'localhost'}:${variant.port}${viewPath(variant.runs?.at(-1)?.path)}`
// The first line a variant was asked to build, without markdown markers, cut to about 100 characters: the
// hub's title for it and, unless keep gets --approach, the approach in its coordination log line.
export function approachLine(text) {
  const line = String(text ?? '').split('\n').map((entry) => entry.replace(/^(?:#+|[-*>])\s+/, '').trim()).find(Boolean) ?? ''
  return line.length > 100 ? `${line.slice(0, 99).trimEnd()}…` : line
}

const EMPTY = () => ({ notes: {}, chosen: null })
// No file is no feedback yet. A file that is there and cannot be read or is not JSON is thrown: a choice must not
// read as none, and a save over it would lose what it held.
export async function readFeedback(file) {
  const text = await readFile(file, 'utf8').catch(error => { if (error.code === 'ENOENT') return 'null'; throw error })
  let value
  try { value = JSON.parse(text) } catch (error) { throw new Error(`${path.basename(file)} of the comparison is damaged (${file}): ${error.message}`, { cause: error }) }
  return value && typeof value === 'object' ? { notes: value.notes ?? {}, chosen: value.chosen ?? null } : EMPTY()
}

class HubError extends Error { constructor(status, message) { super(message); this.status = status } }

// Pure: the next feedback after one note or choice. An empty note removes that variant's note.
export function applyFeedback(feedback, action, body, names, at) {
  if (!body || typeof body !== 'object' || !names.includes(body.variant)) throw new HubError(400, `unknown variant: ${body?.variant}`)
  const next = { notes: { ...feedback.notes }, chosen: feedback.chosen }
  if (action === 'choose') next.chosen = { variant: body.variant, at }
  else if (action === 'note') {
    if (typeof body.note !== 'string') throw new HubError(400, 'note must be a string')
    const note = body.note.trim().slice(0, 2000)
    if (note) next.notes[body.variant] = { note, at }
    else delete next.notes[body.variant]
  } else throw new HubError(404, 'unknown action')
  return next
}

// What the page shows for each variant, from the comparison record: its approach stays the title after
// follow-ups, whose summaries say only what changed.
export function hubModel(record, feedback, alive = processAlive) {
  return { slug: record.slug, feedback, variants: Object.entries(record.variants).map(([name, variant]) => {
    const last = variant.runs?.at(-1)
    return { name, url: urlOf(variant), approach: approachLine(variant.approach), summary: last?.summary ?? '', view: last?.view ?? '',
      ...served(variant, alive), exec: variant.exec ?? null }
  }) }
}

// stamp changes when a variant is served again or rerun: the page then checks and reloads its frame.
function served(variant, alive) {
  const serving = Boolean(variant.server?.pid && alive(variant.server.pid))
  return { serving, stamp: `${serving ? variant.server.pid : ''}:${variant.runs?.at(-1)?.at ?? ''}` }
}

// Whether a page with these response headers refuses a frame on the hub's origin. The hub and a variant
// differ by port, so SAMEORIGIN and 'self' refuse too.
export function refusesFrame(headers, origin) {
  if (/\b(?:deny|sameorigin)\b/i.test(headers.get('x-frame-options') ?? '')) return true
  const hub = new URL(origin)
  const allows = (source) => {
    if (source === '*') return true
    if (/^https?:$/i.test(source)) return source.toLowerCase() === hub.protocol
    const match = /^(?:(https?):\/\/)?(\*|[a-z0-9.-]+|\[[0-9a-f:]+\])(?::(\d+|\*))?(?:\/.*)?$/i.exec(source)
    if (!match) return false
    const [, scheme, host, port] = match
    return (!scheme || `${scheme.toLowerCase()}:` === hub.protocol) && (host === '*' || host.toLowerCase() === hub.hostname) && (port === '*' || (port ?? '80') === (hub.port || '80'))
  }
  return (headers.get('content-security-policy') ?? '').split(',').some((policy) => {
    const sources = policy.split(';').map((directive) => directive.trim().split(/\s+/)).find(([name]) => name.toLowerCase() === 'frame-ancestors')?.slice(1)
    return sources !== undefined && !sources.some(allows)
  })
}

// Why a frame would stay blank, seen from the project machine: the server is gone, the app does not
// answer (or answers 5xx), or it refuses to be framed. The page adds what only the browser can tell.
// An app that is only slow still loads: a frame waits for it as long as it takes.
export async function checkVariant(variant, origin, { alive = processAlive, probe = fetch, timeoutMs = 4000 } = {}) {
  const state = served(variant, alive)
  if (!state.serving) return state
  try {
    const response = await probe(urlOf(variant), { signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel().catch(() => {})
    if (response.status >= 500) return { ...state, answer: 'error', status: response.status }
    return { ...state, answer: 'ok', framing: refusesFrame(response.headers, origin) }
  } catch (error) { return { ...state, answer: error.name === 'TimeoutError' ? 'slow' : 'none' } }
}

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const STYLE = `:root{color-scheme:light dark;--bg:#fff;--fg:#1b1b1b;--muted:#666;--line:#d8d8d8;--accent:#0b63ce;--chosen:#1a7f37;--bad:#cf222e}
@media (prefers-color-scheme:dark){:root{--bg:#161616;--fg:#ececec;--muted:#9a9a9a;--line:#353535;--accent:#5aa2ff;--chosen:#3fb950;--bad:#f85149}}
*{box-sizing:border-box}body{margin:0;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--fg)}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;padding:8px 16px;border-bottom:1px solid var(--line)}
h1{font-size:16px;margin:0}button{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:6px;padding:4px 10px;cursor:pointer}
button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}a{color:var(--accent)}.muted{color:var(--muted)}#chosen{color:var(--chosen);font-weight:600}
main{display:grid;grid-template-columns:repeat(var(--n),minmax(320px,1fr));gap:12px;padding:12px 16px;overflow-x:auto}
.mobile main{grid-template-columns:repeat(var(--n),390px)}
section{display:flex;flex-direction:column;min-width:0;border:1px solid var(--line);border-radius:8px;overflow:hidden}
section.chosen{border-color:var(--chosen);box-shadow:0 0 0 1px var(--chosen)}
.head,.foot{display:flex;flex-direction:column;gap:4px;padding:8px 10px}.head p{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.head .approach{font-weight:600}
.frame{position:relative;height:72vh;overflow:hidden;background:#fff;border-block:1px solid var(--line)}iframe{display:block;border:0;transform-origin:0 0}
.state{position:absolute;inset:0;z-index:1;display:flex;flex-direction:column;gap:8px;align-items:center;justify-content:center;padding:16px;text-align:center;background:var(--bg);color:var(--muted)}.state[hidden]{display:none}
#pager{display:none;gap:8px;align-items:center}.single #pager{display:flex}#position{min-width:4.5em;text-align:center;font-weight:600}
.single main{grid-template-columns:minmax(0,1fr)}.single.mobile main{grid-template-columns:390px;justify-content:center}.single section:not(.current){display:none}
textarea{width:100%;min-height:56px;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:6px;padding:6px;resize:vertical}
.row{display:flex;gap:8px;align-items:center}.measure,.saved{margin:0;overflow-wrap:anywhere;min-width:0}.measure.bad{color:var(--bad)}`

// The two functions below run in the hub page (their source is put into its script), so they use only
// what a browser has. A save that fails says why: the server's first line, shown as text, never as markup.
export function saveError(status, text) {
  const line = String(text ?? '').trim().split('\n')[0].slice(0, 400)
  return 'not saved: ' + (line || (status ? 'the hub answered ' + status : 'the hub does not answer'))
}

export function hubPost(fetch, saveError) {
  return (action, body) => fetch(action, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (response) => {
    if (!response.ok) throw new Error(saveError(response.status, await response.text().catch(() => '')))
    return response.json()
  }, () => { throw new Error(saveError(0, '')) })
}

const SCRIPT = `const sections=[...document.querySelectorAll('section')],watch=new Map(),narrow=matchMedia('(max-width: 900px)')
let width=1280,current=0,manual=false
const fit=()=>document.querySelectorAll('.frame').forEach((box)=>{if(!box.clientWidth)return;const frame=box.querySelector('iframe'),scale=Math.min(1,box.clientWidth/width);frame.style.width=width+'px';frame.style.height=box.clientHeight/scale+'px';frame.style.transform='scale('+scale+')'})
document.querySelectorAll('[data-width]').forEach((button)=>button.onclick=()=>{width=Number(button.dataset.width);document.body.classList.toggle('mobile',width<600);document.querySelectorAll('[data-width]').forEach((other)=>other.setAttribute('aria-pressed',String(other===button)));fit()})
addEventListener('resize',fit)
const json=(route)=>fetch(route,{cache:'no-store'}).then((response)=>{if(!response.ok)throw new Error(response.status);return response.json()})
const reaches=(url)=>fetch(url,{mode:'no-cors',cache:'no-store',signal:AbortSignal.timeout(8000)}).then(()=>true,(error)=>error.name==='TimeoutError')
const say=(section,text,link)=>{const state=section.querySelector('.state');state.hidden=!text;state.firstElementChild.textContent=text;state.lastElementChild.hidden=!link}
async function load(section){
  const name=section.dataset.variant,entry=watch.get(name)??{}
  watch.set(name,entry)
  if(entry.busy)return
  entry.busy=true
  clearTimeout(entry.timer)
  const frame=section.querySelector('iframe'),url=frame.dataset.src
  const retry=(text,ms,link)=>{say(section,text,link);entry.timer=setTimeout(()=>load(section),ms)}
  try{
    const info=await json('check/'+name).catch(()=>null)
    if(!info)return retry('The hub is not answering. Retrying…',3000)
    entry.stamp=info.stamp
    if(!info.serving)return say(section,'Not serving. Ask the session to serve this comparison again.')
    if(info.answer==='none')return retry('Starting: the app has not answered yet. Retrying…',2000)
    if(info.answer==='error')return retry('The app answers '+info.status+'. Retrying…',3000,true)
    if(info.framing)return say(section,'This app refuses to be framed.',true)
    if(info.answer==='ok'&&!(await reaches(url)))return retry('This browser cannot reach port '+new URL(url).port+'. Forward that port, or open the prototypes from GUSTA Choices in VS Code.',3000)
    if(entry.loaded!==info.stamp){frame.src=url;entry.loaded=info.stamp}
    say(section,'')
    fit()
  }finally{entry.busy=false}
}
setInterval(async()=>{
  const status=await json('status').catch(()=>null)
  if(status)for(const section of sections){const entry=watch.get(section.dataset.variant),next=status.variants[section.dataset.variant];if(entry&&next&&entry.stamp!==next.stamp)load(section)}
},4000)
function go(index){
  if(!sections.length)return
  current=(index+sections.length)%sections.length
  sections.forEach((section,i)=>section.classList.toggle('current',i===current))
  document.getElementById('position').textContent=sections[current].dataset.variant+' · '+(current+1)+'/'+sections.length
  for(const section of document.body.classList.contains('single')?[sections[current]]:sections)if(!watch.has(section.dataset.variant))load(section)
  fit()
}
function layout(single){document.body.classList.toggle('single',single);document.querySelectorAll('[data-layout]').forEach((button)=>button.setAttribute('aria-pressed',String((button.dataset.layout==='single')===single)));go(current)}
document.querySelectorAll('[data-layout]').forEach((button)=>button.onclick=()=>{manual=true;layout(button.dataset.layout==='single')})
document.getElementById('prev').onclick=()=>go(current-1)
document.getElementById('next').onclick=()=>go(current+1)
narrow.onchange=()=>{if(!manual)layout(narrow.matches)}
addEventListener('keydown',(event)=>{if(!document.body.classList.contains('single')||event.target.closest?.('textarea'))return;if(event.key==='ArrowLeft')go(current-1);if(event.key==='ArrowRight')go(current+1)})
layout(narrow.matches)
const post=(${hubPost})(fetch,${saveError})
document.querySelectorAll('textarea').forEach((area)=>{let timer;const state=area.closest('.foot').querySelector('.saved');area.oninput=()=>{clearTimeout(timer);state.textContent='…';timer=setTimeout(()=>post('note',{variant:area.dataset.variant,note:area.value}).then(()=>state.textContent='saved',(error)=>state.textContent=error.message),500)}})
document.querySelectorAll('.choose').forEach((button)=>button.onclick=()=>post('choose',{variant:button.dataset.variant}).then((feedback)=>{const chosen=feedback.chosen.variant;document.querySelectorAll('section').forEach((section)=>section.classList.toggle('chosen',section.dataset.variant===chosen));document.getElementById('chosen').textContent='chosen: '+chosen+' — tell the session to keep it'},(error)=>alert(error.message)))`

// The latest `vibe ab exec` under a frame: median, exit codes and the last output line, led by the
// command when the variants' latest measurements ran different commands (their numbers do not compare).
function measured(exec, mixed) {
  if (!exec) return ''
  const codes = exec.exitCodes ?? [], bad = codes.some((code) => code !== 0)
  return `<p class="measure${bad ? ' bad' : ''}" title="${escape(exec.command)}">${mixed ? `<code>${escape(exec.command)}</code> · ` : ''}median ${escape(exec.medianMs)} ms · exit ${escape(codes.join(','))}${exec.last ? ` · <code>${escape(exec.last)}</code>` : ''}</p>`
}

// Pure: the hub page. Every text a session wrote is escaped. The script loads a frame at its variant's
// view path once the app answers, and says why when it cannot: a blank frame explains nothing. A narrow
// window starts with one variant at a time, turned with the arrows.
export function renderHub({ slug, variants, feedback = EMPTY() }) {
  const chosen = feedback.chosen?.variant
  const mixed = new Set(variants.filter((variant) => variant.exec).map((variant) => variant.exec.command)).size > 1
  const sections = variants.map((variant) => {
    const summary = variant.summary.split('\n')[0]
    return `<section data-variant="${escape(variant.name)}"${variant.name === chosen ? ' class="chosen"' : ''}>
<div class="head"><div class="row"><strong>${escape(variant.name)}</strong><a href="${escape(variant.url)}" target="_blank" rel="noopener">open in new tab ↗</a></div>
${variant.approach ? `<p class="approach" title="${escape(variant.approach)}">${escape(variant.approach)}</p>` : ''}<p title="${escape(variant.summary)}">${escape(summary) || '<span class="muted">no run yet</span>'}</p>${variant.view ? `<p class="muted" title="${escape(variant.view)}">view: ${escape(variant.view)}</p>` : ''}</div>
<div class="frame"><iframe data-src="${escape(variant.url)}" title="variant ${escape(variant.name)}"></iframe><div class="state"><span>Checking…</span><a href="${escape(variant.url)}" target="_blank" rel="noopener" hidden>open in new tab ↗</a></div></div>
<div class="foot">${measured(variant.exec, mixed)}<textarea data-variant="${escape(variant.name)}" placeholder="note for ${escape(variant.name)}">${escape(feedback.notes?.[variant.name]?.note ?? '')}</textarea>
<div class="row"><button class="choose" data-variant="${escape(variant.name)}">choose ${escape(variant.name)}</button><span class="saved muted"></span></div></div>
</section>`
  }).join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>A/B ${escape(slug)}</title><style>${STYLE}</style></head>
<body><header><h1>A/B · ${escape(slug)}</h1><div class="row"><button data-width="1280" aria-pressed="true">desktop</button><button data-width="390" aria-pressed="false">mobile 390</button></div>
<div class="row"><button data-layout="grid" aria-pressed="true">side by side</button><button data-layout="single" aria-pressed="false">one at a time</button></div>
<div id="pager"><button id="prev" aria-label="previous variant">←</button><span id="position"></span><button id="next" aria-label="next variant">→</button></div>
<span id="chosen">${chosen ? `chosen: ${escape(chosen)} — tell the session to keep it` : ''}</span></header>
<main style="--n:${variants.length}">
${sections}
</main><script>${SCRIPT}</script></body></html>
`
}

async function readBody(request, limit) {
  const chunks = []
  let size = 0
  // Read to the end even past the limit, so the 413 reaches a client that is still sending.
  for await (const chunk of request) { size += chunk.length; if (size <= limit) chunks.push(chunk) }
  if (size > limit) throw new HubError(413, 'body too large')
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new HubError(400, 'body must be JSON') }
}

// Every request reads the record again, so reruns and restarts show without restarting the hub.
// POSTs must be JSON: a cross-origin page cannot send that without a preflight this hub never allows.
// Only loopback Host names are served, so a rebound DNS name cannot reach the hub. Port forwarding may
// change the port the browser names.
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i
function hubHandler({ recordFile, feedbackFile, alive = processAlive, now = () => new Date().toISOString(), saved = () => {}, probe = fetch }) {
  let queue = Promise.resolve()
  return async (request, response) => {
    const send = (status, type, body) => { response.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' }); response.end(body) }
    try {
      const host = String(request.headers.host ?? '')
      if (!LOOPBACK.test(host)) return send(403, 'text/plain', 'unexpected host\n')
      const record = await readFile(recordFile, 'utf8').then(JSON.parse, () => null)
      if (!record) return send(410, 'text/plain', 'This comparison has ended.\n')
      const route = new URL(request.url, 'http://hub').pathname
      if (request.method === 'GET' && route === '/') return send(200, 'text/html', renderHub(hubModel(record, await readFeedback(feedbackFile), alive)))
      if (request.method === 'GET' && route === '/status') return send(200, 'application/json', JSON.stringify({ variants: Object.fromEntries(Object.entries(record.variants).map(([name, variant]) => [name, served(variant, alive)])) }))
      const checked = request.method === 'GET' ? /^\/check\/([a-z0-9]+)$/.exec(route)?.[1] : null
      if (checked && Object.hasOwn(record.variants, checked)) return send(200, 'application/json', JSON.stringify(await checkVariant(record.variants[checked], `http://${host}`, { alive, probe })))
      const action = request.method === 'POST' ? { '/note': 'note', '/choose': 'choose' }[route] : null
      if (!action) return send(404, 'text/plain', 'not found\n')
      if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) return send(415, 'text/plain', 'JSON only\n')
      const body = await readBody(request, 16 * 1024)
      // One write at a time: two quick notes must not drop each other.
      const next = queue.then(async () => {
        const updated = applyFeedback(await readFeedback(feedbackFile), action, body, Object.keys(record.variants), now())
        await atomicJSON(feedbackFile, updated)
        saved(record.slug)
        return updated
      })
      queue = next.catch(() => {})
      return send(200, 'application/json', JSON.stringify(await next))
    } catch (error) { send(error.status ?? 500, 'text/plain', `${error.message}\n`) }
  }
}
export const createHub = (options) => http.createServer(hubHandler(options))

const listen = (server, port, host) => new Promise((resolve, reject) => {
  server.once('error', reject).listen(port, host, () => { server.off('error', reject); resolve(server) })
})
// Detached entry (bin/gusta-ab-hub.mjs): listens on a free port and tells the CLI which. `localhost`
// may resolve to ::1 first, so the same port answers on both loopbacks (127.0.0.1 only without IPv6).
// It exits by itself once the comparison record is gone (kept or removed).
// publish(root, slug): the person's notes and choice go to the remote copy a few seconds after the last
// one, so they are there when the person walks away without telling the session. setTimer and clearTimer
// are that wait's clock.
export async function hubMain([recordFile, feedbackFile, readyFile, root], { exit = (code) => process.exit(code), checkMs = 30000, publish = null, publishMs = 3000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let pending = null
  const saved = (slug) => {
    if (!publish || !root) return
    clearTimer(pending)
    pending = setTimer(() => { Promise.resolve().then(() => publish(root, slug)).catch(() => {}) }, publishMs)
  }
  const handler = hubHandler({ recordFile, feedbackFile, saved })
  let servers = null
  for (let attempt = 1; !servers; attempt++) {
    const first = await listen(http.createServer(handler), 0, '127.0.0.1')
    const second = await listen(http.createServer(handler), first.address().port, '::1').catch((error) => error)
    if (!(second instanceof Error)) servers = [first, second]
    else if (['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(second.code) || attempt >= 5) servers = [first]
    else first.close()
  }
  const port = servers[0].address().port
  await atomicJSON(readyFile, { pid: process.pid, port })
  const timer = setInterval(() => access(recordFile).catch(() => exit(0)), checkMs)
  timer.unref()
  return { port, close: () => { clearInterval(timer); clearTimer(pending); for (const server of servers) server.close() } }
}
