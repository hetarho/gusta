// The signed-in agent installs what the check still reports missing (WEB-8). It works as the lobby does: as the
// service user, in the root folder and in the lobby's own conversation, so the administrator knows later what it installed.
import { ACTIVITIES, activityLabel } from './chat-activity.mjs'
import { editorChat } from './editor-chat.mjs'
import { HOST_RUNTIME, HOST_USERS } from './host-users.mjs'
import { clean } from './tui-view.mjs'
import { readUiLanguage, translator } from './ui-language.mjs'

// The unattended installations of docs/design-notes.md "Agent tool profile exploration". ~/.local/bin is on the
// service user's PATH.
const NPM = 'npm install -g --prefix "$HOME/.local"'
const PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' }
export const INSTALL = {
  claude: `${NPM} ${PACKAGES.claude}`,
  codex: `${NPM} ${PACKAGES.codex}`,
  agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
}

// How the server updates a tool it installed as above (WEB-51), and where its newest version is read
// (docs/design-notes.md "Agent tool updates"). An npm install is updated through npm, to the version that was read:
// the same command as the first install with that version, so neither can drift and none installs an earlier one.
// agy has no package: its own command takes the newest version, and its manifest is asked for the server's platform.
export const UPDATE = {
  claude: { package: PACKAGES.claude, command: version => `${INSTALL.claude}@${version}` },
  codex: { package: PACKAGES.codex, command: version => `${INSTALL.codex}@${version}` },
  agy: { manifest: platform => `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${platform}.json`, command: () => 'agy update' },
}

// GitHub's package source and the broken system versions are as https://github.com/cli/cli/blob/trunk/docs/install_linux.md
// describes them (read 2026-12-23).
export const PREPARE_INSTRUCTION = `You are the administrator of this machine. You prepare it for GUSTA's always-on server. Nobody can answer you during this turn, so never ask a question.

Install the requirements that the message lists by id, and nothing else:
- git: Git.
- git-client: GitHub's command line client gh, from the system package, or from GitHub's official package source (https://cli.github.com/packages) when the system has none or offers only 2.45 or 2.46, which no longer work. Install it only. The owner signs in later.
- containers: Docker, with its command line client.
- private-network: the Tailscale client, with its system service enabled and running. Install it only. The owner joins the network later.
- page-browser: on Ubuntu and Debian x86_64, google-chrome-stable from Google's own signed package source (https://dl.google.com/linux/chrome/deb/). Never Ubuntu's chromium-browser package, which only starts a snap. Elsewhere a chromium package that is no snap. Leave the browser's sandbox as it is.
- korean-font: the packages fonts-noto-cjk, fonts-noto-color-emoji and fontconfig.
- agent-<tool>: that agent tool, with the command the message gives, without sudo.
- any other id: follow the "next" text of its row in the check.

How to work:
- Use the system package manager, or the vendor's official package source when the system has no package. Use \`sudo -n\` for administrator rights and unattended options, so that no command waits for an answer.
- After the installations run \`${HOST_RUNTIME.gusta} hyper doctor --json\`. Repeat until no listed row has the status "missing". Stop when a row stays missing after you tried its reasonable fixes, and say why.

Never do any of these:
- An owner-only step: signing in to an agent tool or a Git host, joining or approving the private network, or setting web-hostnames. A row with the status "owner-only" is not yours.
- Writing a credential, token, key or sign-in link anywhere: not to the root folder, a project folder, the spec, a report or any other file, and not in your answer.
- Reading or changing a project's files, or changing the users ${HOST_USERS.service} and ${HOST_USERS.project}, their groups or their sudo rules. Never add a user to the docker group.
- Opening a port to the public internet, removing software or deleting data.

At the end report in a few short lines what you installed and, for a listed requirement that is still missing, why. Do not list owner-only steps or anything the message did not list.`

// Runs one turn of `tool`. `missing`: the row ids of the check, with agent-<tool> for a tool the owner asked for.
// `emit(line)` hears each step in the owner's words. Resolves to {ok, report}: whether the turn ended without an
// error, and what the agent said. Only a new check tells whether the server is prepared.
export async function prepare({ root, tool, missing, emit, deps = {} }) {
  const { env = process.env, language = await readUiLanguage() } = deps, t = translator(language)
  let answer = null, activity, step
  // No text of the agent and no command is shown: only the kind of work, or the title of a plan step.
  function frame(event) {
    if (event.type === 'answer' || event.type === 'fatal') answer = { ok: event.type === 'answer' && !event.error, report: String(event.text ?? '').split('\n').map(clean).join('\n').trim() }
    const plan = event.type === 'plan' ? event.snapshot?.plan : null
    const title = plan?.steps[plan.completed]
    if (title && title !== step) emit(clean(step = title))
    if (event.type !== 'progress' || event.activity === activity || !ACTIVITIES.includes(event.activity)) return
    activity = event.activity
    if (!['thinking', 'answering'].includes(activity)) emit(activityLabel(activity, t))
  }
  const engine = await (deps.editorChat ?? editorChat)({ targetRoot: root, env, emit: frame, language, instructions: PREPARE_INSTRUCTION,
    provider: tool, lobby: true, access: 'bypass' })
  try {
    const lines = missing.map(id => { const command = INSTALL[id.replace(/^agent-/, '')]; return `- ${id}${command ? `: ${command}` : ''}` })
    await engine.receive({ type: 'send', text: `Install these requirements on this server:\n${lines.join('\n')}\nReport in ${language === 'ko' ? 'Korean' : 'English'}.` })
  } finally { engine.dispose() }
  return answer ?? { ok: false, report: '' }
}
