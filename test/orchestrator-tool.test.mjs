import test from 'node:test'
import assert from 'node:assert/strict'
import { ORCHESTRATOR_PACE, accountToUse, orchestratorTool } from '../src/orchestrator-tool.mjs'

const account = (pace, fiveHour = null, extra = {}) => ({ label: 'default', limited: false, past: false, pace, fiveHour, ...extra })
const limited = account(50, null, { limited: true })
const past = (pace, fiveHour) => account(pace, fiveHour, { past: true })

// A case is [name, expected, figures]: each key of the figures is a tool in the order of the policy, the first one the
// default, with one account or a list of them.
const answers = (cases, current = null) => {
  for (const [name, expected, figures] of cases) {
    const tools = Object.entries(figures).map(([tool, accounts]) => ({ tool, accounts: [accounts].flat() }))
    assert.equal(orchestratorTool({ base: tools[0].tool, current, tools }), expected, name)
  }
}

test('the values of the rule', () => {
  assert.deepEqual(ORCHESTRATOR_PACE, { short: 7, enough: 10, times: 2, fiveHourFull: 90 })
})

test('the default is left by its pace only when it is short and a tool that is not has twice its pace', () => {
  answers([
    ['6.9 to 13.8', 'codex', { claude: account(6.9), codex: account(13.8) }],
    ['6.9 to 13.7', 'claude', { claude: account(6.9), codex: account(13.7) }],
    ['7 is not short', 'claude', { claude: account(7), codex: account(100) }],
    ['a five-hour share of 90 is short', 'codex', { claude: account(20, 90), codex: account(40) }],
    ['89 is not', 'claude', { claude: account(20, 89), codex: account(40) }],
    ['a short pace is never a target', 'claude', { claude: account(1), codex: account(6.9) }],
    ['a full five-hour share is never a target', 'claude', { claude: account(1), codex: account(50, 90) }],
    ['the higher pace wins', 'agy', { claude: account(1), codex: account(20), agy: account(30) }],
    ['a tie follows the policy', 'codex', { claude: account(1), codex: account(20), agy: account(20) }],
    ['in either order', 'agy', { claude: account(1), agy: account(20), codex: account(20) }],
    ['the pace of a tool is that of its account to use', 'codex', { claude: account(1), codex: [account(50, 90), account(20)] }],
    ['between tools that are past the switch rule alike', 'codex', { claude: past(1), codex: past(20) }],
  ])
})

test('a moved conversation returns once the default has enough, and leaves a tool that became short', () => {
  answers([
    ['stays at 9.9', 'codex', { claude: account(9.9), codex: account(30) }],
    ['returns at 10', 'claude', { claude: account(10), codex: account(30) }],
    ['a full five-hour share keeps it', 'codex', { claude: account(10, 90), codex: account(30) }],
    ['returns when the default has no pace', 'claude', { claude: account(null), codex: account(30) }],
    ['another higher pace does not move it', 'codex', { claude: account(1), codex: account(8), agy: account(100) }],
    ['the default is taken back below 10', 'claude', { claude: account(9.9), codex: account(6) }],
    ['also when its five-hour share made it short', 'claude', { claude: account(9.9), codex: account(30, 90) }],
    ['unless another tool meets both conditions', 'agy', { claude: account(5), codex: account(6), agy: account(10) }],
    ['one under twice the pace does not', 'claude', { claude: account(5), codex: account(6), agy: account(9) }],
    ['a short default without another tool', 'claude', { claude: account(1), codex: account(6) }],
  ], 'codex')
})

test('a missing figure is never a reason to move', () => {
  answers([
    ['no pace on the default', 'claude', { claude: account(null, 90), codex: account(50) }],
    ['no pace on the target', 'claude', { claude: account(1), codex: account(null) }],
    ['no figures at all', 'claude', { claude: account(null), codex: account(null) }],
  ])
})

test('a limit and the switch rule come before the pace', () => {
  answers([
    ['a short tool is taken when no better one stands', 'codex', { claude: limited, codex: account(1) }],
    ['past the switch rule is left for one under it', 'codex', { claude: past(50), codex: account(1, 95) }],
    ['the standing comes before the pace', 'agy', { claude: limited, codex: past(100), agy: account(1) }],
    ['a tool that is not short comes first', 'agy', { claude: limited, codex: account(6), agy: account(null) }],
    ['then the highest pace', 'agy', { claude: limited, codex: account(20), agy: account(30) }],
    ['a tool without a pace follows those with one', 'agy', { claude: limited, codex: account(null), agy: account(8) }],
    ['then the order of the policy', 'codex', { claude: limited, codex: account(20), agy: account(20) }],
    ['one account under a limit is enough to stay', 'claude', { claude: [limited, account(20)], codex: account(100) }],
    ['no other tool stands better', 'claude', { claude: past(50), codex: past(50), agy: limited }],
    ['nothing can run', 'claude', { claude: limited, codex: limited }],
  ])
  answers([
    ['the tool it runs on stays', 'codex', { claude: limited, codex: account(8), agy: account(100) }],
    ['unless it is short', 'agy', { claude: limited, codex: account(6), agy: account(8) }],
    ['a short one can still be the best', 'codex', { claude: limited, codex: account(5), agy: account(3) }],
    ['nothing can run: the moved-to tool', 'codex', { claude: limited, codex: limited }],
    ['a default that stands lower does not take it back', 'codex', { claude: past(100), codex: account(8) }],
  ], 'codex')
})

test('a current tool that no longer counts is chosen for as from the default', () => {
  answers([
    ['it stands lower than the default', 'claude', { claude: account(1), codex: past(100) }],
    ['it stands lower than a third tool', 'agy', { claude: account(5), codex: past(8), agy: account(30) }],
    ['the default is not short', 'claude', { claude: account(8), codex: past(100), agy: account(30) }],
    ['it is not among the tools', 'claude', { claude: account(8), agy: account(30) }],
    ['not among the tools, nothing can run', 'claude', { claude: limited, agy: limited }],
  ], 'codex')
  answers([['it is the default', 'codex', { claude: account(1), codex: account(30) }]], 'claude')
})

test('the account to use is under the switch rule, has room in its five hours and the highest pace', () => {
  const chosen = (...accounts) => accountToUse(accounts.map(([label, ...figures]) => ({ ...account(...figures), label })))?.label ?? null
  // 95% used with 2 days left loses to 50% used with 3 days left.
  assert.equal(chosen(['spent', 5 / 2], ['half', 50 / 3]), 'half')
  assert.equal(chosen(['full', 50, 90], ['room', 1, 89]), 'room')
  assert.equal(chosen(['full', 50, 90], ['unknown', 1]), 'unknown')
  assert.equal(chosen(['past', 50, null, { past: true }], ['under', 1, 95]), 'under')
  assert.equal(chosen(['held', 50, null, { limited: true }], ['free', 1]), 'free')
  assert.equal(chosen(['none', null], ['paced', 1]), 'paced')
  assert.equal(chosen(['first', null], ['second', null]), 'first')
  assert.equal(chosen(['first', 8], ['second', 8]), 'first')
  assert.equal(chosen(['lower', 8.01], ['higher', 8.04]), 'higher')
  assert.equal(chosen(['held', 50, null, { limited: true }]), null)
  assert.equal(chosen(), null)
})
