// Builds the reviewer prompts (one per fixture and bundle) and the coder prompts (one per task).
import { mkdir, writeFile } from 'node:fs/promises'
import { FIXTURES, submitted } from './lib.mjs'
import { BUNDLES } from './bundles.mjs'
const numbered = (source) => source.replace(/\n$/, '').split('\n').map((line, index) => `${String(index + 1).padStart(3)}  ${line}`).join('\n')
const RETURN = (where) => `## What to return

Report every defect that makes the submission break the task statement or behave wrongly for some input. Do not report style, naming, performance, comments or missing tests.

- One proposal per defect. \`where\` is \`${where}\`, \`title\` names the defect, \`problem\` states the wrong behavior, \`evidence\` gives one concrete input with the expected and the actual result.
- Fill every other proposal field with \`-\` and leave \`touches\` empty.
- With no defect return an empty proposals array.
- Start \`summary\` with \`VERDICT: approved\` or \`VERDICT: changes_requested\`, then one sentence.
`
const HEAD = `You are the independent reviewer of a submitted change. Everything you need is in this prompt: do not read repository files, search or run commands.`
export const reviewPrompt = (files) => files.length === 1
  ? `# Review one submitted file\n\n${HEAD}\n\n## Task the author was given\n\n${files[0].spec}\n\n## Submitted file \`${files[0].name}\` (the numbers at the left are line numbers, not part of the file)\n\n\`\`\`\n${numbered(files[0].source)}\n\`\`\`\n\n${RETURN(`${files[0].name}:<line>`)}`
  : `# Review one submitted change of ${files.length} files\n\n${HEAD} The files are independent modules. The numbers at the left are line numbers, not part of the files.\n\n${files.map((file) => `## \`${file.name}\`\n\nTask the author was given:\n\n${file.spec}\n\nSubmitted file:\n\n\`\`\`\n${numbered(file.source)}\n\`\`\`\n`).join('\n')}\n${RETURN('<file>:<line>')}`
export const codePrompt = (spec) => `# Write one module

Everything you need is in this prompt: do not read repository files, search or run commands, and do not write any file.

## Task

${spec}

## What to return

- \`summary\` is the complete source of one ES module (plain JavaScript for Node 22, no imports, the function exported by name) and nothing else: no fence, no explanation.
- \`proposals\` is an empty array.
`
if (process.argv[1]?.endsWith('prompts.mjs')) {
  await mkdir('prompts', { recursive: true })
  for (const fixture of FIXTURES) {
    await writeFile(`prompts/review-${fixture.id}.md`, reviewPrompt([{ name: 'submission.js', spec: fixture.spec, source: submitted(fixture) }]))
    await writeFile(`prompts/code-${fixture.id}.md`, codePrompt(fixture.spec))
  }
  for (const bundle of BUNDLES) await writeFile(`prompts/review-${bundle.id}.md`, reviewPrompt(bundle.files.map((file) => ({ name: file.name, spec: file.fixture.spec, source: file.source }))))
  console.log('prompts written')
}
