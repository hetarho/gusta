// A task check runs its tests with the preload of the package's `test` script (ARCH-41): a `node --test`
// call in the check command gets the --import and --require options of that script that it does not name
// itself. Only words are inserted, after the word `node`; a command this reader cannot place stays as written.
import path from 'node:path'

const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/
const NUMBER = /^\d+(?:\.\d+)?[smhd]?$/
// The launchers that may stand before `node`, each with its options that take the next word.
const LAUNCHERS = new Map(Object.entries({ env: ['-u', '--unset'], timeout: ['-s', '--signal', '-k', '--kill-after'], time: ['-o', '--output', '-f', '--format'],
  nice: ['-n', '--adjustment'], command: [], exec: ['-a'] }))
const PRELOADS = new Map([['--import', '--import'], ['--require', '--require'], ['-r', '--require']])
// Options of node whose value is the next word, besides the preloads.
const VALUED = new Set(['--loader', '--experimental-loader', '--env-file', '-C', '--conditions'])
// `cd` or `pushd` anywhere, and `env -C`: a relative preload would not resolve where the command goes.
const CHANGES_DIRECTORY = /(?<![\w./=-])(?:cd|pushd)(?![\w./=-])|(?<![\w.-])env(?:\s+(?:(?:-u|--unset)\s+[^\s;&|()]+|-(?![a-zA-Z0]*C|-chdir)[^\s;&|()]*|\w+=(?:"[^"]*"|'[^']*'|[^\s;&|()"'])*))*\s+(?:-[a-zA-Z0]*C|--chdir)/

// text[at] opens what these skip; each returns the position after its end.
function afterBackticks(text, at) {
  for (let i = at + 1; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '`') return i + 1
  }
  return text.length
}
function afterSingle(text, at) {
  const end = text.indexOf("'", at + 1)
  return end < 0 ? text.length : end + 1
}
function afterDouble(text, at) {
  for (let i = at + 1; i < text.length;) {
    if (text[i] === '\\') i += 2
    else if (text[i] === '"') return i + 1
    else if (text[i] === '$' && text[i + 1] === '(') i = afterParentheses(text, i + 1)
    else if (text[i] === '`') i = afterBackticks(text, i)
    else i++
  }
  return text.length
}
function afterParentheses(text, at) {
  let depth = 0
  for (let i = at; i < text.length;) {
    if (text[i] === '\\') i += 2
    else if (text[i] === "'") i = afterSingle(text, i)
    else if (text[i] === '"') i = afterDouble(text, i)
    else if (text[i] === '`') i = afterBackticks(text, i)
    else {
      if (text[i] === '(') depth++
      else if (text[i] === ')' && !--depth) return i + 1
      i++
    }
  }
  return text.length
}

// The simple commands of a shell text as words { raw, value, end }: raw as written, value without its
// quotes. A command substitution is part of its word; comments and heredoc bodies are no words. Pure.
function simpleCommands(text) {
  const commands = [], heredocs = []
  let words = [], word = null
  const extend = (at, value) => { word ??= { start: at, value: '' }; word.value += value }
  const endWord = (at) => {
    if (word) words.push({ raw: text.slice(word.start, at), value: word.value, end: at })
    word = null
  }
  const endCommand = (at) => {
    endWord(at)
    if (words.length) commands.push(words)
    words = []
  }
  for (let at = 0; at < text.length;) {
    const char = text[at], next = text[at + 1]
    let end = at + 1
    if (char === '\\') {
      if (next !== '\n') extend(at, next ?? '')
      end = at + 2
    } else if (char === "'" || char === '"') {
      end = char === "'" ? afterSingle(text, at) : afterDouble(text, at)
      extend(at, text.slice(at + 1, end - 1))
    } else if (char === '`') {
      end = afterBackticks(text, at)
      extend(at, text.slice(at, end))
    } else if ('$<>'.includes(char) && next === '(') {
      end = afterParentheses(text, at + 1)
      extend(at, text.slice(at, end))
    } else if (char === '#' && !word) {
      const line = text.indexOf('\n', at)
      end = line < 0 ? text.length : line
    } else if (char === '<' && next === '<') {
      endWord(at)
      const here = text[at + 2] === '<' ? null : /^<<(-?)[ \t]*(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|()<>]+))/.exec(text.slice(at))
      if (here) heredocs.push({ tabs: here[1] === '-', delimiter: here[2] ?? here[3] ?? here[4] })
      end = at + (here ? here[0].length : text[at + 2] === '<' ? 3 : 2)
    } else if (char === ' ' || char === '\t' || char === '\r') endWord(at)
    else if (char === '&' && (text[at - 1] === '>' || text[at - 1] === '<' || next === '>')) extend(at, char)
    else if (char === '\n') {
      endCommand(at)
      for (const { tabs, delimiter } of heredocs.splice(0)) {
        while (end < text.length) {
          const newline = text.indexOf('\n', end), stop = newline < 0 ? text.length : newline
          const line = text.slice(end, stop)
          end = stop + 1
          if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break
        }
      }
    } else if (';|&()'.includes(char)) endCommand(at)
    else extend(at, char)
    at = end
  }
  endCommand(text.length)
  return commands
}

// The `node --test` call a simple command is, with the preloads it names; null for anything else.
function testCall(words, root) {
  let at = 0, launcher = null
  for (; at < words.length; at++) {
    const { raw, value } = words[at]
    if (raw === '{' || raw === '!' || ASSIGNMENT.test(raw)) continue
    const name = path.posix.basename(value)
    if (name === 'node') break
    if (LAUNCHERS.has(name)) launcher = name
    else if (launcher && value.startsWith('-')) { if (LAUNCHERS.get(launcher).includes(value)) at++ }
    else if (!launcher || !NUMBER.test(value)) return null
  }
  const node = words[at]
  if (!node) return null
  const preloads = []
  let test = false, operands = false
  for (let i = at + 1; i < words.length; i++) {
    const { raw, value } = words[i]
    const equals = value.startsWith('--') ? value.indexOf('=') : -1
    const kind = PRELOADS.get(equals < 0 ? value : value.slice(0, equals))
    if (kind) {
      const operand = equals < 0 ? words[++i] : null
      if (equals < 0 && !operand) break
      const named = operand ? operand.value : value.slice(equals + 1)
      // A bare word is a package name and never a path.
      const target = /^(?:\.\.?(?:\/|$)|\/)/.test(named) ? path.resolve(root, named) : named
      preloads.push({ key: `${kind}\u0000${target}`, text: operand ? `${raw} ${operand.raw}` : raw })
    } else if (VALUED.has(value)) i++
    else if (value === '--' || !value.startsWith('-')) operands = true
    else if (value === '--test' && !operands) test = true
  }
  return test ? { node, preloads } : null
}

// The preloads every `node --test` call of the script names; none where its calls differ.
function scriptPreloads(script, root) {
  if (typeof script !== 'string' || CHANGES_DIRECTORY.test(script)) return []
  const calls = simpleCommands(script).map((words) => testCall(words, root)).filter(Boolean)
  const named = calls.map((call) => new Map(call.preloads.map((preload) => [preload.key, preload])))
  if (new Set(named.map((preloads) => JSON.stringify([...preloads.keys()].sort()))).size !== 1) return []
  return [...named[0].values()]
}

// scripts: the root package scripts. root: where the command and the script run.
// → { command: what to run, added: each distinct option that was inserted }. Pure.
export function addTestPreload(command, scripts, root = '/') {
  const unchanged = { command, added: [] }
  const preloads = scriptPreloads(scripts?.test, root)
  if (!preloads.length || CHANGES_DIRECTORY.test(command)) return unchanged
  const added = new Set()
  let text = '', from = 0
  for (const words of simpleCommands(command)) {
    const call = testCall(words, root)
    if (!call) continue
    const missing = preloads.filter((preload) => !call.preloads.some(({ key }) => key === preload.key))
    if (!missing.length) continue
    text += command.slice(from, call.node.end) + missing.map((preload) => ` ${preload.text}`).join('')
    from = call.node.end
    for (const preload of missing) added.add(preload.text)
  }
  return added.size ? { command: text + command.slice(from), added: [...added] } : unchanged
}
