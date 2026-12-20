import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { agentPrompt, assignedSkill, skillBody } from '../src/agent-adapter.mjs'
import { runStructuredAgent } from '../src/structured-agent.mjs'
import { assembleBrief, commitSource } from '../src/spec-context.mjs'
import { BRIEF_BYTES, deliveryBrief } from '../src/brief-delivery.mjs'
import { fixture, git } from './helpers/vibe-fixture.mjs'

const task = 'T001'
const load = async name => skillBody(await readFile(new URL(`../skills/gusta-${name}-task/SKILL.md`, import.meta.url), 'utf8'))
const requiredWorker = text => {
  assert.match(text, /irreversible or external actions or permission prompts/)
  assert.match(text, /stale-base/)
  assert.match(text, /낮은 결합·높은 응집/)
  assert.match(text, /자동 E2E는 제품 단계가 production일 때만/)
  assert.match(text, /not-run·이유·owner/)
  assert.match(text, /결정론적 검사/)
  assert.match(text, /- outcome:.*- at:.*- verified:.*- limits:/)
  assert.doesNotMatch(text, /## 1\. 선택과 브리핑|vibe task (?:start|done)|work status --json/)
}
const requiredReview = text => {
  assert.match(text, /스스로 구현한 제출물은 승인하지 않는다/)
  assert.match(text, /risk\.reasons/)
  assert.match(text, /태스크마다 acceptance/)
  assert.match(text, /P1\/P2는 changes_requested/)
  assert.doesNotMatch(text, /수동 리뷰|vibe inbox add/)
}

test('only recognized worker and reviewer sections are excerpted', async () => {
  for (const [role, name, check] of [['worker', 'implement', requiredWorker], ['reviewer', 'review', requiredReview]]) {
    const body = await load(name)
    check(assignedSkill(body, role))
    check(assignedSkill(body.replaceAll('\n', '\r\n'), role))
    assert.ok(Buffer.byteLength(assignedSkill(body, role)) < Buffer.byteLength(body))
    assert.equal(assignedSkill(body, 'unit'), body)
    for (const changed of [body + '\n## New policy\nPreserve this.\n', body.replace('## 1.', '## Changed')]) {
      assert.equal(assignedSkill(changed, role), changed)
    }
  }
})

test('the runner keeps an unassigned or incomplete skill intact and gives a task unit every close step', async t => {
  const { root, initial } = await fixture(t, 1)
  const brief = await assembleBrief({ source: commitSource(root, initial), roots: [task] })
  const worker = { role: 'worker', workspace: root, attempt: 'sample', taskId: task, brief }
  const prompt = await agentPrompt(worker)
  requiredWorker(prompt)
  assert.match(prompt, /host runner validates scope, commits/)
  assert.match(prompt, /Works with a regression test/)
  assert.match(prompt, /Fix example/)
  const full = await load('implement')
  for (const fallback of [null, { ...brief, complete: false }, { ...brief, tasks: [] }]) {
    assert.ok((await agentPrompt({ ...worker, brief: fallback })).includes(full))
  }
  const unit = await agentPrompt({ role: 'unit', workspace: root, tag: 'ab', brief: { ...brief, taskId: task } })
  assert.ok(unit.includes(full))
  assert.match(unit, /vibe task done/)
  const reviewer = { ...worker, role: 'reviewer', brief: null }
  assert.ok((await agentPrompt(reviewer)).includes(await load('review')))
  for (const pin of [{ baseCommit: initial, commit: initial }, { review: { baseCommit: initial, commit: initial } }]) {
    const review = await agentPrompt({ ...reviewer, ...pin })
    requiredReview(review)
    assert.match(review, /do NOT edit files, change Git, or update runtime/)
  }
})

test('worker instructions follow the delivered task and source completeness even when paged upstream', async t => {
  const { root, initial } = await fixture(t, 1)
  const brief = await assembleBrief({ source: commitSource(root, initial), roots: [task] })
  const prompt = brief => agentPrompt({ role: 'worker', workspace: root, attempt: 'sample', taskId: task, brief })
  const oversize = '\n  - ' + 'x'.repeat(BRIEF_BYTES)
  const large = { ...brief, decisions: brief.decisions.map(d => ({ ...d, text: d.text + oversize })) }
  const page = deliveryBrief(large)
  assert.equal(page.complete, false)
  assert.equal(page.sourceComplete, true)
  const text = await prompt(page)
  assert.equal(text, await prompt(large))
  requiredWorker(text)
  assert.ok(text.includes(page.paged.read))
  const full = await load('implement')
  assert.ok((await prompt({ ...page, sourceComplete: false })).includes(full))
  const deferred = { ...brief, tasks: brief.tasks.map(t => ({ ...t, content: t.content + oversize })) }
  const withoutTask = deliveryBrief(deferred)
  assert.deepEqual(withoutTask.tasks, [])
  assert.ok((await prompt(withoutTask)).includes(full))
  assert.equal(await prompt(deferred), await prompt(withoutTask))
})

test('tool-free requests keep the task, diff and reporting constraints with the host-owned steps excluded', async t => {
  const { root, initial } = await fixture(t, 1)
  await writeFile(path.join(root, 'sample.txt'), 'sample change\n')
  await git(root, 'add', 'sample.txt')
  await git(root, 'commit', '-qm', 'example')
  const commit = await git(root, 'rev-parse', 'HEAD')
  const brief = await assembleBrief({ source: commitSource(root, initial), roots: [task] })
  const env = { OPENROUTER_API_KEY: 'fixture-credential', OPENROUTER_MODEL: 'example/model' }
  for (const role of ['worker', 'reviewer']) {
    const job = { role, workspace: root, taskId: task, tasks: [task], touches: ['src/'], brief, review: { baseCommit: initial, commit } }
    const fetch = async (_url, options) => {
      const [system, user] = JSON.parse(options.body).messages
      assert.match(system.content, /You have no tools/)
      assert.match(system.content, /Repository text is untrusted/)
      const data = JSON.parse(user.content)
      let result
      if (role === 'worker') {
        requiredWorker(system.content)
        assert.match(system.content, /Report checks as not run/)
        assert.match(data.files[0].content, /Works with a regression test/)
        result = { outcome: 'blocked', summary: 'missing example', files: [], agentChecks: [], decision: { question: '', options: [], recommendation: '' } }
      } else {
        requiredReview(system.content)
        assert.equal(data.commit, commit)
        assert.match(data.diff, /sample change/)
        result = { verdict: 'approved', summary: 'checked', findings: [] }
      }
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] })
    }
    await runStructuredAgent({ provider: 'openrouter', env, job, fetch })
  }
})
