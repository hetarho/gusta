// What a coordinator is doing during a turn, as one word from a closed set.
// Tool names, inputs, outputs and reasoning text stay with the child process.
export const ACTIVITIES = ['thinking', 'answering', 'reading', 'searching', 'editing', 'running', 'web', 'agent', 'tool', 'waiting']

// Provider tool names (read_file, Bash, grep_search, WebFetch, …) map by kind. The first match wins.
const KINDS = [
  ['web', /web|browser|url|fetch/i],
  ['agent', /subagent|^(task|agent)$/i],
  ['running', /command|bash|shell|exec|terminal/i],
  ['editing', /write|edit|replace|patch|sed|delete|create|move/i],
  ['searching', /grep|search|find|glob/i],
  ['reading', /read|view|list|cat|^ls$/i],
]
function toolKind(name) {
  if (typeof name !== 'string') return 'tool'
  return KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? 'tool'
}

// One stream event to its activity, or null when the event says nothing new.
export function chatActivity(provider, event) {
  if (!event || typeof event !== 'object') return null
  if (provider === 'agy') {
    const step = event.event === 'step_update' && event.step_update
    if (!step) return null
    if (step.step_type === 'tool') return step.state === 'DONE' ? 'thinking' : toolKind(step.tool_name)
    if (step.step_type === 'agent_response') return step.state !== 'DONE' && step.text_delta ? 'answering' : 'thinking'
    return step.step_type === 'user_input' ? 'thinking' : null
  }
  if (provider === 'claude') {
    if (event.type === 'system' || event.type === 'user') return 'thinking'
    if (event.type !== 'stream_event') return null
    const inner = event.event
    if (inner?.type === 'message_start') return 'thinking'
    if (inner?.type === 'content_block_delta') return inner.delta?.type === 'text_delta' ? 'answering' : null
    if (inner?.type !== 'content_block_start') return null
    const block = inner.content_block
    if (block?.type === 'text') return 'answering'
    if (block?.type === 'tool_use' || block?.type === 'server_tool_use') return toolKind(block.name)
    return /thinking/.test(block?.type ?? '') ? 'thinking' : null
  }
  if (event.type === 'turn.started') return 'thinking'
  if (event.type !== 'item.started' && event.type !== 'item.completed') return null
  const kind = { command_execution: 'running', file_change: 'editing', web_search: 'web', mcp_tool_call: 'tool', reasoning: 'thinking', agent_message: 'answering' }[event.item?.type]
  if (!kind) return null
  return event.type === 'item.completed' && kind !== 'answering' ? 'thinking' : kind
}

// The terminal chat names the activity in its hint. The VS Code panel keeps its own copy of these words.
const LABELS = {
  thinking: ['Thinking', '생각하는 중'], answering: ['Writing the answer', '답변을 쓰는 중'],
  reading: ['Reading files', '파일을 읽는 중'], searching: ['Searching', '찾는 중'], editing: ['Editing files', '파일을 고치는 중'],
  running: ['Running a command', '명령을 실행하는 중'], web: ['Checking the web', '웹을 확인하는 중'],
  agent: ['Working with an agent', '에이전트와 작업하는 중'], tool: ['Using a tool', '도구를 쓰는 중'],
  waiting: ['Waiting for background work', '맡긴 작업을 기다리는 중'],
}
export function activityLabel(activity, t) {
  return Object.hasOwn(LABELS, activity ?? '') ? t(...LABELS[activity]) : null
}
