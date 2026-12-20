import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Only the Antigravity process is simulated. All stdin framing, executable
// discovery, routing and structured-output validation use the production code.
export async function fakeGoogle(temporary, body) {
  const bin = path.join(temporary, 'google-bin')
  await mkdir(bin)
  const log = path.join(bin, 'calls')
  await writeFile(path.join(bin, 'agy'), `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
const value = flag => args[args.indexOf(flag) + 1]
const log = ${JSON.stringify(log)}
if (args[0] === '--version') { console.log('1.5.31'); process.exit() }
if (args[0] === '--help') { console.error('  login    Sign in\\n  --input-format --output-format --json-schema --disable-slash-commands --mode --sandbox --model'); process.exit() }
if (args[0] === 'login') process.exit(fs.existsSync(log + '.logout') ? 1 : 0)
const input = JSON.parse(fs.readFileSync(0, 'utf8'))
const content = input.message.content
const schema = args.includes('--json-schema') && JSON.parse(value('--json-schema'))
const data = schema ? JSON.parse(content.split('USER\\n').at(-1)) : {
  prompt: content, owner: process.env.GUSTA_ORCHESTRATOR,
  agents: process.env.GUSTA_YAMMY_AGENTS, access: process.env.GUSTA_YAMMY_ACCESS
}
const credentials = Object.keys(process.env).filter(k=> /API_KEY|ADC_AUTH|GOOGLE_APPLICATION_CREDENTIALS/.test(k))
fs.appendFileSync(log, JSON.stringify({ data, args, cwd: process.cwd(), credentials, input: input.event }) + '\\n')
function reply(answer) {
  console.log(JSON.stringify({event:'step_update',step_update:{text_delta:'internal progress'}}))
  console.log(JSON.stringify({event:'result',result:{status:'SUCCESS',structured_output:answer,usage:{input_tokens:39,output_tokens:14,cache_read_tokens:4}}}))
}
${body}
`, { mode: 0o755 })
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH,
    OPENROUTER_API_KEY: 'unused-openrouter-key', GEMINI_API_KEY: 'unused-gemini-key', GOOGLE_API_KEY: 'unused-google-key', AGY_ADC_AUTH: 'true' }
  for (const key of ['GUSTA_ORCHESTRATOR', 'GUSTA_ROLE', 'GUSTA_VIBE_UNIT', 'GUSTA_GOOGLE_MODEL']) delete env[key]
  const calls = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  return { env, log, calls }
}
