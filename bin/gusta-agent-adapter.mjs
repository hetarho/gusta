#!/usr/bin/env node
import { writeFile } from 'node:fs/promises'
import { executeAgentAdapter } from '../src/agent-adapter.mjs'
import { LIMIT_EXIT, failureLine } from '../src/provider-limits.mjs'
import { ADAPTER_INPUT_LIMIT, COMMAND_ADAPTER_ENV, WRAPPED_ADAPTER } from '../src/adapter-input.mjs'

try {
  const args = process.argv.slice(2)
  const options = {}
  while (args.length) {
    const key = args.shift()
    if (!['--provider', '--model', '--effort', '--provider-flag'].includes(key) || !args[0]) throw new Error('adapter: --provider codex|claude|agy [--model name] [--effort level] [--provider-flag flag ...]')
    // The host passes only optional flags it found in the installed CLI's --help.
    if (key === '--provider-flag') (options.flags ??= []).push(args.shift())
    else options[key.slice(2)] = args.shift()
  }
  // Decoded as one UTF-8 stream: a character split across two chunks stays one character.
  process.stdin.setEncoding('utf8')
  let input = '', size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size <= ADAPTER_INPUT_LIMIT) input += chunk
  }
  const wrapped = process.env[COMMAND_ADAPTER_ENV]
  if (wrapped) {
    await writeFile(wrapped, WRAPPED_ADAPTER).catch(() => {})
    throw new Error(WRAPPED_ADAPTER)
  }
  // The host pages a large brief before it sends it; this is the backstop, with the real size.
  if (size > ADAPTER_INPUT_LIMIT) throw new Error(`adapter input is ${size} chars, over the ${ADAPTER_INPUT_LIMIT}-char limit: no model ran. The host sends a large brief paged; if the task's own part is still over, split the task.`)
  const result = await executeAgentAdapter({ ...options, job: JSON.parse(input) })
  process.stdout.write(`${JSON.stringify(result)}\n`)
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  // A usage or rate limit, an overload or a sign-in failure: one {"failure":{...}} line and its own exit
  // code, so the host moves the unit to another combination instead of counting a failed attempt.
  if (error.failure) process.stdout.write(`${failureLine(error.failure)}\n`)
  process.exitCode = error.failure ? LIMIT_EXIT : 1
}
