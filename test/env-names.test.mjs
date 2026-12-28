import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { ENV, envNames, readEnv, underBothNames } from '../src/env-names.mjs'
import { conversationOfEnv, INSTANCE_ENV, PROJECT_ENV } from '../src/hyper-contract.mjs'

// The table of ARCH-42: the new name and the former one.
const TABLE = [
  ['GUSTA_WEB', 'GUSTA_HYPER'],
  ['GUSTA_WEB_CONVERSATION', 'GUSTA_HYPER_CONVERSATION'],
  ['GUSTA_WEB_PROJECT', 'GUSTA_HYPER_PROJECT'],
  ['GUSTA_WEB_PROJECT_TOKEN', 'GUSTA_HYPER_PROJECT_TOKEN'],
  ['GUSTA_WEB_CONTROL', 'GUSTA_HYPER_CONTROL'],
  ['GUSTA_HOST_DEV', 'GUSTA_HYPER_DEV'],
  ['GUSTA_HOST_INSTANCE', 'GUSTA_HYPER_INSTANCE'],
]

test('each variable has the two names of the table, and the contract names it by the new one', () => {
  assert.deepEqual(Object.values(ENV).map(envNames), TABLE)
  assert.deepEqual(PROJECT_ENV, { token: 'GUSTA_WEB_PROJECT_TOKEN', control: 'GUSTA_WEB_CONTROL', project: 'GUSTA_WEB_PROJECT', conversation: 'GUSTA_WEB_CONVERSATION' })
  assert.equal(INSTANCE_ENV, 'GUSTA_HOST_INSTANCE')
})

test('a read takes the new name first and then the former one', () => {
  for (const [name, former] of TABLE) {
    const environments = [{ [name]: 'new', [former]: 'old' }, { [name]: 'new' }, { [former]: 'old' }, { OTHER: 'x' }]
    assert.deepEqual(environments.map(env => readEnv(env, name)), ['new', 'new', 'old', undefined], name)
  }
  const id = '11111111-2222-4333-8444-555555555555'
  assert.equal(conversationOfEnv({ GUSTA_WEB_CONVERSATION: id, GUSTA_HYPER_CONVERSATION: id.replace('1', '9') }), id)
})

test('values are set under both names', () => {
  assert.deepEqual(underBothNames({ [ENV.mark]: '1', [ENV.project]: 'aaa' }), { GUSTA_WEB: '1', GUSTA_HYPER: '1', GUSTA_WEB_PROJECT: 'aaa', GUSTA_HYPER_PROJECT: 'aaa' })
})

test('a name that is none of the new ones is refused, a former one included', () => {
  for (const name of ['GUSTA_HYPER', 'GUSTA_ROLE', undefined]) {
    for (const use of [() => envNames(name), () => readEnv({}, name), () => underBothNames({ [name]: '1' })]) assert.throws(use, /Not a variable of the host or its screen/)
  }
})

// A loop reads the mark before its late import of the contract module, whose file another version can have replaced.
test('the module imports nothing', () => {
  assert.doesNotMatch(readFileSync(new URL('../src/env-names.mjs', import.meta.url), 'utf8'), /^\s*import\b|\bfrom\s+'|\bimport\(/m)
})
