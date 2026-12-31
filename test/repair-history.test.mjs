import assert from 'node:assert/strict'
import test from 'node:test'
import { askedFindings, earlierReviews, repairHistory, sameFailure, taskOutcome } from '../src/repair-history.mjs'

test('no earlier repair gives no text; one or more give each repair, its outcome and the order to test the assumption first', () => {
  assert.deepEqual(repairHistory([]), [])
  const [order, ...one] = repairHistory([{ id: 'T002', asked: 'P1 a.js:1:\nWrong.', outcome: 'cache is cleared' }])
  const steps = ['one sentence', 'come out differently', 'Only then change code', '`outcome:` line'].map((words) => order.indexOf(words))
  assert.ok(steps.every((at, index) => at > (steps[index - 1] ?? -1)), order)
  assert.deepEqual(one, ['Earlier repair T002 | asked: P1 a.js:1: Wrong. | outcome: cache is cleared'])
  const four = repairHistory(['T002', 'T003', 'T004', 'T005'].map((id) => ({ id, asked: 'x', outcome: id === 'T005' ? 'y'.repeat(400) : null })))
  assert.deepEqual(four, [order, 'Earlier repair T003 | asked: x | outcome: no result', 'Earlier repair T004 | asked: x | outcome: no result', `Earlier repair T005 | asked: x | outcome: ${'y'.repeat(300)}`])
  // src/repair-task.mjs and `failing:` lines name a failure that already has its repair.
  assert.ok(four.every((line) => !line.startsWith('failing:')))
})

test('a task file gives its findings without those of the repairs before it, and only a filled outcome', () => {
  const file = (result) => `# T003 Fix\n> st:todo\n\n## impl notes\n- Review of T002: wrong\n- P1 a.js:1: Wrong.\n- P2 b.js:2: Slow.\n- Earlier repair T002 | asked: P1 a.js:1: Old. | outcome: done\n\n## result\n${result}\n`
  assert.equal(askedFindings(file('')), 'P1 a.js:1: Wrong.; P2 b.js:2: Slow.')
  assert.deepEqual(['', '- outcome:', '- outcome: -', '- outcome: <what works now>', '- outcome: retries keep the key'].map((result) => taskOutcome(file(result))), [null, null, null, null, 'retries keep the key'])
})

test('the same failure is the same command or check id and, where both name tests, a test in common', () => {
  const check = (command, tests = [], id) => ({ command, tests, ...(id ? { id } : {}) })
  for (const [one, other, same] of [
    [check('a'), check('a'), true], [check('a'), check('b'), false], [check('a', [], 'unit'), check('b', [], 'unit'), true],
    [check('a', ['x', 'y']), check('a', ['y']), true], [check('a', ['x']), check('a', ['y']), false], [check('a', ['x']), check('a'), true],
  ]) assert.equal(sameFailure(one, other), same, JSON.stringify([one, other]))
})

test('the earlier reviews are those of a reviewer that the worker corrected, each with the review that followed', () => {
  const review = (id, more = {}) => ({ id, owner: 'reviewer-1', verdict: 'changes_requested', invalidationReason: 'correction assigned', summary: `summary ${id}`,
    findings: [{ priority: 'P2', where: 'a:1', message: id }, { priority: 'P3', where: 'a:2', message: 'optional' }], ...more })
  const [one, check, dropped, two, three] = [review('r1'), review('c1', { owner: 'task-check' }), review('r2', { invalidationReason: 'review snapshot changed' }), review('r3'), review('r4')]
  assert.deepEqual(earlierReviews({ correction: one, reviewHistory: [one] }), [])
  assert.deepEqual(earlierReviews({ correction: three, reviewHistory: [one, check, dropped, two, three] }),
    [{ id: 'review 1', asked: 'P2 a:1: r1', outcome: 'summary r2' }, { id: 'review 2', asked: 'P2 a:1: r3', outcome: 'summary r4' }])
  // The repair turn of a broken task check, and one after a failed integration, is no second correction by a reviewer.
  for (const owner of ['task-check', 'integration']) assert.deepEqual(earlierReviews({ correction: review('x', { owner }), reviewHistory: [one, two, review('x', { owner })] }), [])
  assert.deepEqual(earlierReviews({}), [])
})
