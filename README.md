# <img src="https://gusta.haeram.me/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

**English** · [한국어](README.ko.md)

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> Cultivate your taste continuously, and open yours to the world.

GUSTA is a **kit for product engineers**, the people who build products. AI makes several options and puts them in front of you. You choose.

## Get started

Use GUSTA in any of these places:

- [**GUSTA in your agent**](docs/cli.md#직접-설치하기): the skills in Claude Code, Codex and the other supported tools.
- [**GUSTA on your VPS**](docs/vps-setup.md): always on, used from your phone. It needs a Linux machine with systemd, a home machine included.

In your editor, use [**GUSTA for VS Code**](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta). The steps below are for VS Code.

Install Git and Node.js 20+ on the project machine. In a trusted VS Code window, run **GUSTA: Install or Update Global CLI** and follow the setup questions. Choose **Actions → New Project** to fill in VISION before selecting a technology stack. GUSTA initializes Git and makes the first commit in the new folder.

Choose **F1 → GUSTA: Open Chat**. Use **Chat** to talk and to delegate implementation and review to the coordinator. **Tasks** shows what is left and what can start now. In both VS Code and the terminal UI, open **[Choices](docs/choices.md)** to compare sketches, prototypes and Yammy improvements.

![GUSTA in VS Code with tasks and settings on the left and design choices on the right](https://gusta.haeram.me/assets/img/gusta-vscode.png)

[Check the defaults before you run](#check-the-defaults-before-you-run) · [Remote SSH](vscode/README.md#remote-ssh-wsl-and-dev-containers) · [Website](https://gusta.haeram.me/)

## Philosophy — we are curators

AI now makes the music, the images and the products. We still choose what to play, what to hang and what to ship. Whatever we make, what reaches people in the end is our taste.

A curator sets the concept of a show, chooses the works and decides the order people see them in. A product is made the same way: its concept, its content, and the order in which people meet it.

So in GUSTA, AI makes and you choose. **Our taste is the product.**

GUSTA also saves tokens by reusing code across prototypes. [Benchmark](docs/history/variant-reuse/README.md)

## See it, then choose

When something has to be decided, GUSTA offers several options without being asked, makes them and shows them to you. You compare them with your own eyes and choose.

| What to decide | What GUSTA shows you | What you do |
| --- | --- | --- |
| Screen layout and flow | Several wireframes drawn with your project's UI components | See them side by side on one page and keep the ones you like |
| Feel, performance, implementation approach | Two to six prototypes built in real code | Open them side by side at desktop and mobile widths, try them, and pick one |

Options you don't choose never reach the product.

Choose **`ab-mode`** in VS Code’s **Config** view or in **Settings** in the terminal UI. Your choice applies to new comparisons.

- **Speed** (`speed`) starts all prototypes independently at the same time.
- **Balanced** (`balanced`, default) shares selected types and function signatures from planning and starts all prototypes together.
- **Tokens** (`tokens`) can also reuse a new file. If only options one and three need it, only the third waits for the first. Each can then change its own copy.

## Two entry skills

Tell **GUSTA** what you want in a sentence, such as “Let me filter the list by date.” It asks what needs deciding, shows you options and builds your choice. Saved decisions and tasks carry over to your next conversation.

In the mood for something special? **Yammy** has a planning agent take your seat, work a proposal into a running result and then ask you to look. In the web client a run makes one proposal after another until its time is over; elsewhere it makes one. Nothing is adopted until you say so.

- **Start at once:** press **Yammy now** in the web client, **Yammy** in VS Code's GUSTA Chat, or type `/gusta-yammy`.
- **Set an interval:** set `yammy-interval` to `6h`, `3d` or another whole number of hours or days. It is `off` by default, needs the always-on server (`gusta vps`), and each run uses provider quota for up to `yammy-hours`.
- **Take over:** write a message in the run's conversation. The planning agent leaves and does not return. You do not need to stop a response first, but the terminal chat takes no input while one works.

**Yammy Omakase** is the exception. From a trusted device, press **Yammy Omakase** above the web lobby’s input box and choose 1, 3 or 7 days. When you confirm, agents decide what to build in a new project. Their orchestrator adopts proposals on your behalf. You authorize provider quota for that period and one public deployment accessible to anyone with the link. You judge the result after deployment or hear what stopped it.

[How a Yammy run works](docs/self-improve.md#yammy로-제안-받기) (Korean)

<details>
<summary>Use the skills directly in Claude Code and Codex</summary>

With the global CLI installed, run `gusta install` once in your project. Start a new chat with `/gusta` in Claude Code or Antigravity CLI, or `$gusta` in Codex.

With a plan in place, `/gusta` alone starts the remaining work immediately. Use `/gusta-yammy` for Yammy. In Codex, use `$gusta` and `$gusta-yammy`.

Use Git and Node.js 20+. Review and commit the installed files under `.claude/skills/`, `.agents/skills/` and `.agents/gusta/` with `.gusta-lock.json` so other worktrees can use them.

To refresh existing skills, run `/gusta update` or `$gusta update`. In Gemini CLI, GitHub Copilot, OpenCode and other clients that read shared skills, ask “Use the gusta skill to plan this feature.” [More installation options](docs/cli.md#설치-위치)

</details>

## Check the defaults before you run

Check each value and its source in **Config** in VS Code or **Settings** in the terminal UI. Each key uses the project value first, then the global value, then the package default. [Settings and inheritance](docs/cli.md#설정-확인하기)

| Setting | Default behavior | How to change it |
| --- | --- | --- |
| Permissions | Unattended coding sessions use `permission-mode: bypass`. They can run commands without approval or a sandbox, independently of your chat settings. | Set `permission-mode` to `acceptEdits`. Codex reviewers and scouts run without a sandbox in either mode; only their prompt stops them from using the network, pushing or writing outside the checkout. |
| Remote branches | Even with `push: false`, GUSTA pushes completed work to separate remote branches, as well as Yammy candidates that earlier runs saved. This can trigger CI. | In merge mode with `push: false`, set `session-push` to `false` to disable these copies. |
| Automatic use | Optional instructions in `CLAUDE.md` or `AGENTS.md` ask the agent to use GUSTA for project changes and answer questions directly. | Set `auto-call` to `false` for opt-in use. |

**Turning off work branch uploads** still allows session records and specs to sync. [Planning commits can go directly to the integration branch](docs/branching.md#브랜치-전략).

## Coordinate multiple tools from the terminal

With Git and Node.js 20+ installed, install the CLI once and launch it in any folder.

```sh
npm install -g @haeram/gusta@latest
gusta
```

Use `gusta setup` to revisit preferences and `gusta new` to create a child project. `gusta projects list` shows registered projects and local update branches prepared on CLI upgrades. Review and merge them yourself. `gusta outline --json` shows the document hierarchy without loading full decision text.

Record the problem, intended outcome and essential product value in `spec/ssot/VISION.md`. Use `gusta taste show --defaults` to see confirmed project and global preferences. [Learn how a choice becomes a preference](docs/choices.md).

![GUSTA terminal home with shortcuts, task status and the message box](https://gusta.haeram.me/assets/img/gusta-terminal.png)

Press **Ctrl+O** to open a project and choose a tool you’re signed in to. Use **Ctrl+G** to follow your agents' work.

**Ctrl+N** starts a chat, **Ctrl+R** opens history and **Ctrl+P** changes providers. A switch keeps the conversation on this machine. The new provider receives recent messages on your next turn and starts with a fresh cache. Press **F2** when an update appears. [Terminal guide](docs/terminal.md)

- **Chat inside GUSTA.** Select `claude`, `codex` or `agy` to keep follow-up questions in the same terminal. Ask in plain words: the coordinator picks the GUSTA skill and runs other agents after you confirm the scope.
- **Follow the team.** In the Ctrl+G menu, track plans, answer an agent's question or stop a run.
- **Open a development tool.** Choose an installed CLI from `claude`, `codex`, `agy`, `copilot`, `gemini` and `opencode`.
- **Delegate work.** Every conversation can use the [same work commands](docs/cli.md#여러-에이전트에-맡기기). Automatic execution and fallback choose among Claude Code, Codex and Antigravity (`agy`) by the [`agents` policy](docs/cli.md#agents-정책): a plain sentence you can edit, or a list of tools in order.

## Command every project from your phone

`gusta vps` is one always-on server on your own machine. It holds your project clones and signed-in AI tools. On your phone, a lobby hands each request to the right project, and every project has a room where you answer questions, approve and stop. It assigns work and never edits a project itself.

- **Three planes.** The control plane (web client, rooms) accepts only paired devices and listens on loopback by default; your private network carries it to the phone. The preview plane is a separate listener that serves previews only. The external plane stays off until you connect a host name of your own, then gives a temporary, limited session from outside that network.
- **Room controls.** Choose a theme in lobby Settings; each room menu holds project settings, the inbox and conversation actions. A room asks you to install or update its GUSTA when needed.
- **Pairing.** `gusta vps pair` prints a one-time code, valid for 10 minutes, for a new device. `gusta vps devices` lists and revokes devices.
- **Previews.** Ask in a room to open a branch on its own address. With a public preview base, **anyone who has the address can open it**.
- **Accounts.** `gusta agents accounts add claude work` adds a second Claude Code or Codex sign-in. Work moves to the next account or tool when one reaches its limit.

On a Linux server with systemd, install Node.js 20+ and GUSTA, run `gusta vps`, do the steps it shows as yours and pair your phone. You approve a project's rights requests in its room. From the lobby you change the screens (checked on dev before prod), upgrade, and see what it remembers. Automatic setup uses Tailscale and Cloudflare. An older server under your own account is set up again. [Set up the always-on server](docs/vps-setup.md)

## The name

*Gusta* is Latin for “taste!”, and in Spanish *me gusta* means “I like it”. To taste, then pick what you like: the name stands for taste. The first letters of the motto above spell GUSTA.

| Letter | Latin | Meaning |
| --- | --- | --- |
| **G** | *gustum* | taste |
| **U** | *usque* | continuously |
| **S** | *sere* | sow and cultivate |
| **T** | *tuum* | yours |
| **A** | *aperi* | open |

## Guides

The detailed guides are in Korean.

[Workflow](docs/workflow.md) · [Branches and verification](docs/branching.md) · [Unattended runs](docs/autopilot.md) · [Parallel work](docs/parallel-work.md) · [Yammy](docs/self-improve.md) · [CLI](docs/cli.md) · [Toolkits](docs/cli.md#툴킷) · [Usage measurement](docs/usage-measurement.md)

[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
