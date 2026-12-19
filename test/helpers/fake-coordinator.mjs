import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function fakeCoordinator(root, name, base = process.env) {
  const bin = path.join(root, 'bin')
  await mkdir(bin, { recursive: true })
  const log = path.join(bin, 'requests')
  const env = { ...base, PATH: bin + path.delimiter + base.PATH }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_VIBE_UNIT', 'GUSTA_ROLE']) delete env[key]
  await writeFile(path.join(bin, name), `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args.includes('--help')) {
  console.log('--sandbox --output-schema --output-last-message --json --print --output-format --json-schema --permission-mode --allowedTools --tools --permission-prompts')
  console.log("  --effort (low, high)\\n  --model 'sonnet'")
  process.exit(0)
}
if (args.includes('--version')) { console.log('test'); process.exit(0) }
if (args[0] === 'debug') { console.log(JSON.stringify({models:[{slug:'test-coder'},{slug:'hidden',visibility:'hide'}]})); process.exit(0) }
if (args[0] === 'auth' || args[0] === 'login') { console.log('private login response'); process.exit(0) }
const prompt = fs.readFileSync(0, 'utf8')
const send = object => console.log(JSON.stringify(object))
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt, routerKey: process.env.OPENROUTER_API_KEY,
  yammyCodex: process.env.GUSTA_YAMMY_CODEX, googleKey: !!(process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY) }) + '\\n')
console.error('private log')
send({type:'system', text:'private event'})
if (args.includes('--output-last-message')) {
  fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({summary:'codex report', proposals:[]}))
} else if (args.includes('--json-schema')) {
  send({type:'result', subtype:'success', is_error:false, structured_output:{summary:'claude report', proposals:[]}})
} else if (prompt.endsWith('wait')) setInterval(()=>{}, 1000)
else if (args.includes('--print')) {
  send({type:'stream_event',event:{delta:{type:'text_delta', text:'partial'}}})
  send({type:'result', subtype:'success', session_id:'example-session',
    result: prompt.endsWith('다른 도구에 질문') ? '확인해 볼게요.\\nGUSTA_ACTION /scout google,google check' : '답변입니다.'})
} else {
  send({type:'thread.started',thread_id:'example-thread'})
  send({type:'item.completed',item:{type:'agent_message', text:'답변입니다.'}})
  send({type:'turn.completed'})
}
`, { mode: 0o755 })
  return { env, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse) }
}
