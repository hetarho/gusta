import test from 'node:test'
import assert from 'node:assert/strict'
import { agentPrompt } from '../src/agent-adapter.mjs'

test('a merge unit is given only the pinned land merge and its task checks', async () => {
  const recovery = { reason: 'land-conflict', land: 'refs/heads/delivery', behind: 'abcd1234', conflicts: ['shared.txt'] }
  const prompt = await agentPrompt({ role: 'unit', workspace: '/project', recovery })
  assert.match(prompt, /Merge refs\/heads\/delivery at abcd1234.*both sides' intent.*shared.txt/)
  assert.match(prompt, /vibe check --tier task and commit the merge.*Never rebase, force, push.*outcome completed.*abort the merge/)
  assert.doesNotMatch(prompt, /Recovery unit for undefined/)
})
