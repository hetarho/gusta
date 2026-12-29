import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Claude's input stays open during its turn (ARCH-13), so a fake reads the first line and not to the end.
export const claudeLine = `(() => {
  const fs = require('node:fs'), byte = Buffer.alloc(1), bytes = []
  while (fs.readSync(0, byte) && byte[0] !== 10) bytes.push(byte[0])
  return JSON.parse(Buffer.from(bytes).toString()).message.content
})()`
export const claudePrompt = `${claudeLine}.find(part => part.type === 'text').text`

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
  console.log('--input-format --mode --settings --conversation --dangerously-skip-permissions --model --effort --no-server')
  console.log("  --effort (low, high)\\n  --model 'sonnet'")
  process.exit(0)
}
if (args.includes('--version')) { console.log('test'); process.exit(0) }
if (args[0] === 'debug') { console.log(JSON.stringify({models:[{slug:'test-coder'},{slug:'hidden',visibility:'hide'}]})); process.exit(0) }
if (args[0] === 'auth' || args[0] === 'login') { console.log('private login response'); process.exit(0) }
if (args[0] === 'models') { console.log('test-agent-high\\tTest Agent (High)'); process.exit(0) }
if (args[0] === 'conversations') process.exit(0)
const agy = ${JSON.stringify(name === 'agy')}
// Claude and agy read one stream-json user event. Images come inline for Claude.
const inline = !agy && args.includes('--input-format') ? ${claudeLine} : null
const input = inline ? '' : fs.readFileSync(0, 'utf8')
const prompt = agy ? JSON.parse(input.trim().split('\\n')[0]).message.content : inline ? inline.find(part => part.type === 'text').text : input
// Images: inline blocks (Claude), --image files (Codex) or paths named in the prompt (agy), as they exist during the turn.
const images = inline ? inline.filter(part => part.type === 'image').map(part => part.source.media_type + ':' + Buffer.from(part.source.data, 'base64').length) : []
const paths = args.flatMap((arg, index) => arg === '--image' ? [args[index + 1]] : []).concat(agy ? prompt.match(/\\S*gusta-images-\\S*?image-\\d+\\.\\w+/g) ?? [] : [])
const send = object => console.log(JSON.stringify(object))
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt, cwd: process.cwd(), images, paths, sizes: paths.map(file => fs.existsSync(file) ? fs.statSync(file).size : -1),
  tool: ${JSON.stringify(name)}, agents: process.env.GUSTA_YAMMY_AGENTS, access: process.env.GUSTA_YAMMY_ACCESS, kept: process.env.GUSTA_YAMMY_SETTINGS, project: process.env.GUSTA_SETTINGS_PROJECT }) + '\\n')
console.error('private log')
send({type:'system', text:'private event'})
const answer = prompt.endsWith('다른 도구에 질문') ? '확인해 볼게요.'
  : prompt.endsWith('long answer') ? 'if (a) {\\n\\tb()\\n}\\n' + '가'.repeat(13000) + ' the end'
  : prompt.endsWith('code first') ? '\\n\\tif (a) {\\n\\t\\tb()\\n\\t}\\n'
  : prompt.endsWith('pick some') ? 'Which?\\n\\n\x60\x60\x60choices several\\nred\\nblue\\n\x60\x60\x60'
  : prompt.endsWith('ask me') ? 'Go on?\\n\\n\x60\x60\x60choices\\nyes\\nno\\n\x60\x60\x60' : '답변입니다.'
if (agy) {
  const conversation_id = args.includes('--conversation') ? args[args.indexOf('--conversation') + 1] : 'example-conversation'
  // A tool step carries its input and output: neither may reach the chat.
  send({event:'step_update', step_update:{conversation_id, step_type:'tool', state:'ACTIVE', tool_name:'read_file', tool_info:{name:'read_file', parameters:{Path:'/private tool input'}}}})
  send({event:'step_update', step_update:{conversation_id, step_type:'tool', state:'DONE', tool_name:'read_file', tool_info:{name:'read_file', output:'private tool output'}}})
  send({event:'step_update', step_update:{conversation_id, step_type:'agent_response', state:'ACTIVE', text_delta:'partial'}})
  const structured = args.includes('--json-schema') ? { structured_output: {summary:'agy report', proposals:[]} } : {}
  send({event:'result', result:{conversation_id, status:'SUCCESS', response: answer, ...structured}})
} else if (args.includes('--output-last-message')) {
  fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify({summary:'codex report', proposals:[]}))
} else if (args.includes('--json-schema')) {
  send({type:'result', subtype:'success', is_error:false, structured_output:{summary:'claude report', proposals:[]}})
} else if (prompt.endsWith('wait')) setInterval(()=>{}, 1000)
else if (args.includes('--print') && prompt.endsWith('in background')) {
  // The session answers, stays open for its background task, reads one more line and ends with its input.
  const tasks = list => send({type:'system', subtype:'background_tasks_changed', tasks:list})
  const result = text => send({type:'result', subtype:'success', session_id:'example-session', result:text})
  send({type:'user', isReplay:true, message:{role:'user', content:inline}})
  tasks([{task_id:'task-1', task_type:'local_bash'}])
  result('Started.')
  const content = ${claudeLine}
  send({type:'user', isReplay:true, message:{role:'user', content}})
  result('Read: ' + content[0].text)
  tasks([])
  send({type:'system', subtype:'init', model:'test'})
  result('Finished.')
  fs.readFileSync(0)
} else if (args.includes('--print')) {
  send({type:'stream_event',event:{type:'content_block_start',content_block:{type:'tool_use',name:'Read',input:{file_path:'/private tool input'}}}})
  send({type:'user',message:{content:[{type:'tool_result',content:'private tool output'}]}})
  send({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta', text: prompt.endsWith('ask me') ? 'Go on?\\n\\n\x60\x60\x60cho' : prompt.endsWith('pick some') ? 'Which?\\n\\n\x60\x60\x60choices sev' : 'partial'}}})
  send({type:'result', subtype:'success', session_id:'example-session',
    result: answer})
} else {
  send({type:'thread.started',thread_id:'example-thread'})
  send({type:'item.started',item:{type:'command_execution', command:'private tool input'}})
  send({type:'item.completed',item:{type:'command_execution', command:'private tool input', aggregated_output:'private tool output'}})
  send({type:'item.completed',item:{type:'agent_message', text:'답변입니다.'}})
  send({type:'turn.completed'})
}
`, { mode: 0o755 })
  return { env, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse) }
}
