import { readFile } from 'node:fs/promises'
import { sections } from './spec-format.mjs'
import { SkillPackageError } from './errors.mjs'

export async function vibeFormat(options = {}) {
  const markdown = await readFile(new URL('../skills/gusta-create-architecture/assets/FORMAT.md', import.meta.url), 'utf8')
  const names = { task: ['Notation', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'State rules'], state: ['State rules', 'Sessions'], ssot: ['Frontmatter', 'Principles', 'Notation'], report: ['Sessions'], ideation: ['Notation', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'Reading', 'State rules'], reading: ['Reading'], settings: ['Settings'],
    kit: ['ID', 'Skeletons (section order fixed; only (opt) may be omitted; no sections beyond the skeleton)', 'State rules'] }
  // Toolkit records are written by `gusta toolkit` alone: their lines ride only in the kit excerpt.
  const TOOLKIT_LINE = /^(?:- kit\b|- Toolkit\b|\| toolkit \|)/
  // Work outside any session is no part of a task: its line names --result only as an option of the command.
  // Which session holds a task is decided by the CLI when a session starts one: that rule rides in the state excerpt.
  const NOT_TASK_LINE = /^- (?:waiting line|Held task)\b/
  const requested = names[options.section] ?? [options.section]
  const map = sections(markdown)
  if (!requested.every((name) => map.has(name))) throw new SkillPackageError(`알 수 없는 FORMAT section: ${options.section}`)
  const entries = requested.map((name) => {
    let lines = map.get(name)
    if (name !== 'Frontmatter' && ['task', 'state', 'report', 'ssot', 'ideation', 'kit'].includes(options.section)) {
      const topic = { task: /task|acceptance|result|touches|base:|st:|dep:|\[v\]/i, state: /STATE|active|inbox|log|push|report/i, report: /report|autopilot|loop/i, ssot: /decision|SSOT|\[o\]|\[x\]|\[\?\]|rev|chg/i, ideation: /ideation|IDEATION|flow/i, kit: TOOLKIT_LINE }[options.section]
      const selected = []
      let keep = false
      for (const line of lines) {
        if (/^\S/.test(line)) keep = topic.test(line) && (options.section === 'kit' || !TOOLKIT_LINE.test(line)) && !(options.section === 'task' && NOT_TASK_LINE.test(line))
        if (keep) selected.push(line)
      }
      lines = selected
    }
    return { name, text: lines.join('\n').trim() }
  })
  return { schemaVersion: 1, section: options.section, sections: entries }
}
