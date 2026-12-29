import assert from 'node:assert/strict'
import { test } from 'node:test'

import { assembleTaskBoard } from '../src/task-board.mjs'
import { WORK_KINDS } from '../src/work-ranking.mjs'

const board = async (field) => {
  const task = `# T001 api\n> st:todo | ssot:- | base:- | dep:-${field}\n`
  const { tasks } = await assembleTaskBoard({ files: ['T001.api.md'], archive: [], read: async (file) => file === 'spec/tasks/T001.api.md' ? task : null })
  return tasks[0]
}

test('the board carries the kind a task may name, else null', async () => {
  for (const kind of WORK_KINDS.filter((kind) => kind !== 'orchestrate')) assert.equal((await board(` | kind:${kind}`)).kind, kind)
  for (const field of ['', ' | kind:-', ' | kind:orchestrate', ' | kind:design']) assert.equal((await board(field)).kind, null, field)
})
