import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import host from '../vscode/chat/host.cjs'
import * as protocol from '../src/chat-frames.mjs'
import { ACTIVITIES, activityLabel, chatActivity } from '../src/chat-activity.mjs'

const step = fields => ({ event: 'step_update', step_update: { conversation_id: 'c', ...fields } })

test('agy steps name thinking, the tool kind and the answer, as agy 1.6.1 sends them', () => {
  const turn = [
    [step({ step_type: 'user_input', state: 'DONE' }), 'thinking'],
    [step({ step_type: 'agent_response', state: 'ACTIVE', text_delta: 'I will look.' }), 'answering'],
    [step({ step_type: 'agent_response', state: 'DONE', text_delta: '\n' }), 'thinking'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'read_file', tool_info: { parameters: { Path: '/x' } } }), 'reading'],
    [step({ step_type: 'tool', state: 'DONE', tool_name: 'read_file' }), 'thinking'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' }), 'running'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'write_to_file' }), 'editing'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'grep_search' }), 'searching'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'read_url_content' }), 'web'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'invoke_subagent' }), 'agent'],
    [step({ step_type: 'tool', state: 'ACTIVE', tool_name: 'ask_question' }), 'tool'],
    [{ event: 'init', init: { tools: ['read_file'] } }, null],
    [{ event: 'result', result: { status: 'SUCCESS' } }, null],
  ]
  for (const [event, activity] of turn) assert.equal(chatActivity('agy', event), activity, JSON.stringify(event))
})

test('Claude and Codex events map to the same activities', () => {
  const claude = [
    [{ type: 'system', subtype: 'init' }, 'thinking'],
    [{ type: 'stream_event', event: { type: 'message_start' } }, 'thinking'],
    [{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } }, 'thinking'],
    [{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Grep' } } }, 'searching'],
    [{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Bash' } } }, 'running'],
    [{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', name: 'Task' } } }, 'agent'],
    [{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'server_tool_use', name: 'web_search' } } }, 'web'],
    [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta' } } }, null],
    [{ type: 'user', message: { content: [{ type: 'tool_result' }] } }, 'thinking'],
    [{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a' } } }, 'answering'],
    [{ type: 'assistant', message: {} }, null],
  ]
  for (const [event, activity] of claude) assert.equal(chatActivity('claude', event), activity, JSON.stringify(event))
  const codex = [
    [{ type: 'turn.started' }, 'thinking'],
    [{ type: 'item.started', item: { type: 'reasoning' } }, 'thinking'],
    [{ type: 'item.started', item: { type: 'file_change' } }, 'editing'],
    [{ type: 'item.started', item: { type: 'web_search' } }, 'web'],
    [{ type: 'item.started', item: { type: 'mcp_tool_call' } }, 'tool'],
    [{ type: 'item.completed', item: { type: 'file_change' } }, 'thinking'],
    [{ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }, 'answering'],
    [{ type: 'item.started', item: { type: 'todo_list' } }, null],
    [null, null],
  ]
  for (const [event, activity] of codex) assert.equal(chatActivity('codex', event), activity, JSON.stringify(event))
})

test('the CLI, the extension host and the panel name the same activities', () => {
  assert.deepEqual(host.activities, ACTIVITIES)
  const view = readFileSync(new URL('../vscode/chat/view/main.js', import.meta.url), 'utf8')
  const table = view.match(/const ACTIVITY = \{([\s\S]*?)\n\}/)[1]
  assert.deepEqual([...table.matchAll(/(\w+): \[/g)].map(match => match[1]).sort(), [...ACTIVITIES].sort())
  for (const activity of ACTIVITIES) assert.ok(activityLabel(activity, (en, ko) => en + ko))
  assert.equal(activityLabel('constructor', en => en), null)
})

test('the host passes only known activities and the elapsed turn time to the view', async () => {
  const posted = [], handlers = []
  const folder = { name: 'Local', uri: { scheme: 'file', fsPath: '/work' } }
  const vscode = { workspace: { workspaceFolders: [folder], isTrusted: true }, window: {}, commands: {} }
  const chat = host.chatController({ vscode, protocol, post: event => posted.push(structuredClone(event)), refresh() {},
    connect({ receive }) {
      handlers.push(receive)
      receive({ type: 'ready', provider: 'agy', name: folder.name })
      return { send() {}, dispose() {} }
    },
  })
  await chat.receive({ type: 'ready', generation: posted.at(-1).generation })
  const receive = handlers[0]
  receive({ type: 'start', text: 'hello', speaker: 'agy' })
  const started = posted.at(-1)
  assert.equal(started.activity, '')
  assert.ok(started.active && started.elapsed >= 0 && started.elapsed < 1000)
  receive({ type: 'progress', text: 'partial', activity: 'reading' })
  assert.deepEqual([posted.at(-1).type, posted.at(-1).activity, posted.at(-1).text], ['progress', 'reading', 'partial'])
  receive({ type: 'progress', text: 'partial', activity: '/private/path' })
  assert.equal(posted.at(-1).activity, '')
  receive({ type: 'progress', text: 'partial' })
  assert.equal(posted.at(-1).activity, '')
  receive({ type: 'progress', text: 'partial', activity: 'running' })
  receive({ type: 'answer', text: 'done' })
  assert.equal(posted.at(-1).activity, '')
  assert.equal(posted.at(-1).elapsed, 0)
  chat.dispose()
})
