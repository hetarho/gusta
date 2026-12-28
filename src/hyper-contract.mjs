// Kept for a loop or a work run of an older version that outlived the restart and imports this file late (HYPER-59).
// It reads its environment by the names it finds here, and that environment has the former names alone.
import { ENV, envNames } from './env-names.mjs'

export * from './web-contract.mjs'
export { WEB_COMMANDS as HYPER_COMMANDS, webStateDir as hyperStateDir } from './web-contract.mjs'
const former = name => envNames(name)[1]
export const PROJECT_ENV = { token: former(ENV.token), control: former(ENV.control), project: former(ENV.project), conversation: former(ENV.conversation) }
export const INSTANCE_ENV = former(ENV.instance)
