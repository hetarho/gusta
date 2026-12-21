// npm postinstall has no reliable TTY. Never prompt in a lifecycle hook.
import { isGlobalCLI } from '../src/cli-update.mjs'

try {
  if (await isGlobalCLI()) {
    const { maintainProjects } = await import('../src/project-updates.mjs')
    const result = await maintainProjects()
    if (result && !result.ok) console.error('Review project updates with gusta projects list')
  }
} catch (error) {
  console.error('GUSTA project maintenance: ' + error.message + '\nRetry with gusta projects update')
}
