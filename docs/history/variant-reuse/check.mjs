import { spawnSync } from 'node:child_process'

export function declarations(answer) {
  const cleaned = answer
    .trim()
    .replace(/^```(?:[a-zA-Z]+)?\s*/, '')
    .replace(/\s*```$/, '')
  const hits = [...cleaned.matchAll(/^\s*function\s+((?:prepare|view)\d*)\s*\(/gm)]
  return new Map(hits.map((match, i) => [match[1], cleaned.slice(match.index, hits[i + 1]?.index).trim()]))
}

// Use a separate process without file, network or process permissions. No host
// objects are injected into the VM, and only a boolean crosses back to Node.
function verify(helper, view, arm, examples) {
  const program = `
  'use strict';
  ${helper}
  ${view}
  const actual = prepare;
  let calls = 0;
  prepare = (...args)=>{ calls++; return actual(...args) };
  const same = (a,b)=>JSON.stringify(a)===JSON.stringify(b);
  ${JSON.stringify([[[], []], ...examples])}.every(([items,expected])=>{
    const before = JSON.stringify(items);
    if(!same(prepare(items),expected) || before!==JSON.stringify(items)) return false;
    calls = 0;
    const rendered = ${arm === 'P'} ? expected.join(" | ") : expected.map((v,i)=>(i+1)+") "+v).join("\\n");
    return view(items)===(rendered||"-") && calls===1 && before===JSON.stringify(items);
  })`
  const child = spawnSync(
    process.execPath,
    [
      '--permission',
      '--no-addons',
      '--max-old-space-size=48',
      '-e',
      'const vm=require("node:vm");const ok=vm.runInNewContext(' +
        JSON.stringify(program) +
        ',Object.create(null),{timeout:200,contextCodeGeneration:{strings:false,wasm:false}});process.exitCode=ok===true?0:1',
    ],
    { timeout: 2000, env: {}, stdio: 'ignore' },
  )
  return child.status === 0
}

export function check(set, arm, answer, producer) {
  const given = declarations(answer)
  const source = arm === 'R' ? declarations(producer) : given
  const results = {}
  for (const [i, t] of set.entries()) {
    const suffix = set.length === 1 ? '' : String(i + 1)
    const key = 'prepare' + suffix,
      name = 'view' + suffix
    const helper = source.get(key)?.replaceAll(new RegExp('\\b' + key + '\\b', 'g'), 'prepare')
    const code = given
      .get(name)
      ?.replaceAll(new RegExp('\\b' + key + '\\b', 'g'), 'prepare')
      .replace('function ' + name, 'function view')
    const valid = given.size === set.length * (arm === 'R' ? 1 : 2) && helper && code
    results[t.id] = !valid ? 'format' : verify(helper, code, arm, t.examples) ? 'pass' : 'failed'
  }
  return results
}
