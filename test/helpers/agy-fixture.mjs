import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Only the Antigravity process is simulated. Discovery, flags, stdin framing, routing and
// structured-output checks use the production code. body runs per model call; reply(answer) answers it.
export async function fakeAgy(temporary, body) {
  const bin = path.join(temporary, 'agy-bin')
  await mkdir(bin)
  const log = path.join(bin, 'calls')
  await writeFile(path.join(bin, 'agy'), `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const log = ${JSON.stringify(log)}
if (args[0] === '--version') { console.log('1.5.31'); process.exit() }
if (args[0] === '--help') { console.error('--input-format --output-format --json-schema --mode --sandbox --settings --conversation --dangerously-skip-permissions --model --effort --no-server --prompt-interactive'); process.exit() }
if (args[0] === 'models') { console.log('example-model-high\\tExample (High)'); process.exit() }
if (args[0] === 'login' || args[0] === 'conversations') process.exit()
const input = JSON.parse(fs.readFileSync(0, 'utf8').trim().split('\\n')[0])
const prompt = input.message.content
const id = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : 'conversation-1'
fs.appendFileSync(log, JSON.stringify({ args, prompt, cwd: process.cwd() }) + '\\n')
function reply(answer) {
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer)
  console.log(JSON.stringify({ event: 'step_update', step_update: { conversation_id: id, step_type: 'agent_response', text_delta: 'internal progress' } }))
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: id, status: 'SUCCESS', response: text,
    ...(typeof answer === 'string' ? {} : { structured_output: answer }), usage: { input_tokens: 39, output_tokens: 14, cache_read_tokens: 4 } } }))
}
${body}
`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, GEMINI_API_KEY: 'unused-gemini-test-key-0123456789' }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT']) delete env[key]
  const calls = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  return { env, log, calls }
}
