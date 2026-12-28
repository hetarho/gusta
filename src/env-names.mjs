// The environment variables of the always-on host and its screen, by what each holds: [its name, its former name].
// A version before the rename sets and reads the former name alone. While a return to one is supported (WEB-59), each
// is set, stripped and looked for under both names (ARCH-42), through the three functions below.
const PAIRS = {
  mark: ['GUSTA_WEB', 'GUSTA_HYPER'], // The server started this session.
  conversation: ['GUSTA_WEB_CONVERSATION', 'GUSTA_HYPER_CONVERSATION'],
  project: ['GUSTA_WEB_PROJECT', 'GUSTA_HYPER_PROJECT'],
  token: ['GUSTA_WEB_PROJECT_TOKEN', 'GUSTA_HYPER_PROJECT_TOKEN'],
  control: ['GUSTA_WEB_CONTROL', 'GUSTA_HYPER_CONTROL'],
  dev: ['GUSTA_HOST_DEV', 'GUSTA_HYPER_DEV'],
  instance: ['GUSTA_HOST_INSTANCE', 'GUSTA_HYPER_INSTANCE'],
}
const FORMER = new Map(Object.values(PAIRS))

// The name of each variable. The functions take it and refuse any other.
export const ENV = Object.fromEntries(Object.entries(PAIRS).map(([what, [name]]) => [what, name]))

// Both names of a variable, the new one first.
export function envNames(name) {
  if (!FORMER.has(name)) throw new Error(`Not a variable of the host or its screen: ${name}`)
  return [name, FORMER.get(name)]
}

// The value of a variable in `env`, or undefined.
export function readEnv(env, name) {
  const [current, former] = envNames(name)
  return env[current] ?? env[former]
}

// `values`, an object of variables, with each value under both names.
export const underBothNames = values =>
  Object.fromEntries(Object.entries(values).flatMap(([name, value]) => envNames(name).map(key => [key, value])))

// The id of the conversation a session works for, or undefined. A project session can set it: it only places something
// and gives no right (ARCH-18).
export function conversationOfEnv(env) {
  const id = readEnv(env, ENV.conversation)
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id ?? '') ? id : undefined
}
