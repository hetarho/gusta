// The owner's theme (HYPER-15): one choice on the server, shown by every client. The names are THEMES of the contract.
import nodeFs from 'node:fs'
import path from 'node:path'
import { CONTRACT, hyperStateDir, THEMES } from './hyper-contract.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

/**
 * @param {string} dir the server state folder
 * @param {(now: {theme: string}) => void} announce tells every client
 */
export function themeChoice({ dir, announce, fs = nodeFs }) {
  const file = path.join(dir, 'theme.json')
  let theme = load()

  // A missing or damaged file, or a name this version does not have, only loses the choice.
  function load() {
    let saved
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    return THEMES.names.includes(saved?.theme) ? saved.theme : THEMES.default
  }

  return {
    read: () => ({ theme }),
    // `body` is {theme}. A change counts only once it is stored.
    async choose(body) {
      const next = body?.theme
      if (!THEMES.names.includes(next)) {
        const t = translator(await readUiLanguage())
        const names = THEMES.names.join(', ')
        throw Object.assign(new Error(t(`There is no such theme. Choose one of ${names}.`, `그런 테마는 없습니다. ${names} 중에서 고르세요.`)), { statusCode: 400 })
      }
      if (next !== theme) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        fs.writeFileSync(`${file}.tmp`, JSON.stringify({ theme: next }) + '\n', { mode: 0o600 })
        fs.renameSync(`${file}.tmp`, file)
        theme = next
        announce({ theme })
      }
      return { theme }
    },
  }
}

export const create = ({ env, journal }) => themeChoice({ dir: hyperStateDir(env), announce: now => journal.append('system', 'theme', now) })

export const routes = (context, service) => [
  { ...CONTRACT.routes.theme, handler: () => service.read() },
  { ...CONTRACT.routes.chooseTheme, handler: ({ body }) => service.choose(body) },
]
