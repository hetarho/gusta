# <img src="https://raw.githubusercontent.com/hetarho/gusta/main/site/assets/img/gusta.png" width="36" height="36" alt="" align="center"> GUSTA

**English** · [한국어](README.ko.md)

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> Cultivate your taste continuously, and open yours to the world.

GUSTA is a **kit for product engineers**, the people who build products. AI makes several options and puts them in front of you. You choose.

[Install the skills](#install), then start inside your development tool or run `gusta` in the terminal.

| Start in | How to start | Who coordinates the work |
| --- | --- | --- |
| Claude Code or [Antigravity CLI](https://antigravity.google/docs/skills/) (`agy`) | `/gusta` or `/gusta-yammy` | The current conversation |
| Codex | `$gusta` or `$gusta-yammy` | The current conversation |
| Gemini CLI, GitHub Copilot, OpenCode or another client that reads `.agents/skills` | “Use the gusta skill to plan this feature” | The current conversation |
| [Terminal](#coordinate-multiple-tools-from-the-terminal) | `gusta` | Your project or global choice |

For example, start with `/gusta` in `agy` and ask Claude and Codex to investigate in parallel. The conversation in `agy` stays in charge even if Codex is your terminal default.

On the [website](https://gusta-cli.netlify.app/) you can pick a concept, choose the works and set their order to open an exhibition of your own.

## Philosophy — we are curators

AI now makes the music, the images and the products. We still choose what to play, what to hang and what to ship. Whatever we make, what reaches people in the end is our taste.

A curator sets the concept of a show, chooses the works and decides the order people see them in. A product is made the same way: its concept, its content, and the order in which people meet it.

So in GUSTA, AI makes and you choose. **Our taste is the product.**

## See it, then choose

When something has to be decided, GUSTA offers several options without being asked, makes them and shows them to you. You compare them with your own eyes and choose.

| What to decide | What GUSTA shows you | What you do |
| --- | --- | --- |
| Screen layout and flow | Several wireframes drawn with your project's UI components | See them side by side on one page and keep the ones you like |
| Feel, performance, implementation approach | Two to six prototypes built in real code | Open them side by side at desktop and mobile widths, try them, and pick one |

Options you don't choose never reach the product.

## Two entry skills

| Command | When to use it |
| --- | --- |
| `/gusta` | You know what to build. Say it in a sentence, and GUSTA does the asking, the showing and the building. |
| `/gusta-yammy` | The special. When you don't know what to work on, let it improve the product on its own. |

In Codex they are `$gusta` and `$gusta-yammy`.

### `/gusta` — say it, and GUSTA takes it from there

Describe what you want in a sentence. GUSTA creates `spec/` if it doesn't exist yet.

```text
/gusta I want to filter the list by date.
```

Should the filter offer presets like “Today” or let people pick a date range? GUSTA asks, and for anything you need to see before deciding it offers wireframes or prototypes itself. It saves the decisions in `spec/ssot/` and the implementation plan in `spec/tasks/`, so you can pick up the work in a new session. Planning leaves your product code untouched.

You don't have to type `/gusta` every time. With the GUSTA note in your project, any request that changes the project goes through GUSTA ([automatic use](#check-the-defaults-before-you-run)).

Once you have a plan, **preview the task list** with `npx @haeram/gusta board` in a terminal. Use `/gusta init` in chat to choose an agent and branch strategy if you haven't already.

| In chat | What happens |
| --- | --- |
| `/gusta` | **Runs the remaining tasks** or explains what's blocking them. |
| `/gusta Implement the date filter now` | Updates the spec, then runs only the tasks for this request and their unfinished prerequisites. |
| `/gusta review-code` | Proposes improvements for you to review without editing code. |

GUSTA checks and commits each task, then runs the project's integration checks. The report shows what passed, what went untested and where the commits ended up. Run `npx @haeram/gusta vibe inbox list` to review the agent's decisions and anything it left for you, such as an unresolved data deletion policy.

## The special — `/gusta-yammy`

Not sure what to work on next? Let it improve the product on its own. You might taste something special.

```text
/gusta-yammy
```

No plan and no task list. For the time you set, Yammy looks for what to improve and serves each idea on its own branch. Taste the evidence and test results and keep the ones you like. Only what you choose is verified and integrated, and the rest never reaches the product.

```text
/gusta-yammy Look for performance improvements for 30 minutes
/gusta-yammy Show me the candidates
/gusta-yammy Apply only option 2
```

Asking GUSTA to find work on its own also starts Yammy.

By default, Yammy spends **up to two hours** looking for performance improvements. The 30-minute limit above applies to that run only. Use `/gusta config yammy-hours 1` to set a one-hour default or `/gusta config yammy-level quality` to include bugs and maintainability.

## Install

You need Git and Node.js 20+. Install the terminal command once, then install and check the skills at the root of each repository.

```bash
npm install -g @haeram/gusta@latest
gusta --version
gusta install
gusta check
```

For skills alone, run `npx @haeram/gusta@latest install`. This leaves the shell's PATH unchanged.

**VS Code** 1.106+ users can [install GUSTA](https://marketplace.visualstudio.com/items?itemName=hetarho.gusta) on the local desktop. Run **F1 → GUSTA: Open Chat** for the chat and work board on the right. In an empty window choose a folder first. Use **GUSTA: Show Sidebar** for task documents and settings. In an SSH window, chat uses VS Code shell integration and GUSTA CLI 0.23.5+ in the remote project. See the [installation and update guide](vscode/README.md).

Review and commit the installed skills in `.claude/skills/`, `.agents/skills/` and `.agents/gusta/` along with `.gusta-lock.json`. GUSTA starts implementation in a separate Git worktree, so it needs those files in Git.

**Existing projects** can use `/gusta update` (`$gusta update` in Codex) to refresh their installed skills. Run `npx @haeram/gusta@latest install --agent shared` once to add shared skills for `agy` and other compatible clients. The same command installs only the shared skills in a new project. Codex reads shared skills, so adding them moves managed Codex copies to the shared location to prevent duplicate entries.

Open a **new chat** and start with `/gusta`. In `agy` you can also run `/skills reload`. Codex lists only `$gusta` and `$gusta-yammy`. To select a step, type its name after `$gusta`, for example `$gusta sketch`.

Before your first run, [check the permissions and remote settings](#check-the-defaults-before-you-run).

## Check the defaults before you run

Run `/gusta config` to see the current settings. The commands below update `spec/SETTINGS.md`. Run `/gusta config` again to verify the change.

| Setting | Default behavior | How to change it |
| --- | --- | --- |
| Permissions | Unattended coding sessions use `permission-mode: bypass`. They can run commands without approval or a sandbox, independently of your chat settings. | Restrict permissions with `/gusta config permission-mode acceptEdits`. |
| Remote branches | Even with `push: false`, GUSTA pushes completed work and reviewed Yammy candidates to separate remote branches. This can trigger CI. | In merge mode with `push: false`, disable these copies with `/gusta config session-push false`. |
| Automatic use | Optional instructions in `CLAUDE.md` or `AGENTS.md` ask the agent to use GUSTA for project changes and answer questions directly. | Make GUSTA opt-in with `/gusta config auto-call false`. |

**Turning off work branch uploads** still allows session records and specs to sync. [Planning commits can go directly to the integration branch](docs/branching.md#브랜치-전략).

## Coordinate multiple tools from the terminal

Install the `gusta` command once and choose your default tool. For example, sign in to the [Antigravity CLI](https://antigravity.google/docs/install/?tab=cli) and run the following in a project with shared skills installed.

```bash
npm install -g @haeram/gusta@latest
gusta config set --global orchestrator agy
gusta run --dry-run
gusta
```

The last command opens the terminal UI. Type a request or press Ctrl+O to browse projects. Type to filter folders, press → to browse inside or Enter to open. Tab switches to recent projects. Run `gusta run` to open `/gusta` in `agy` directly. To include a request, run `gusta run -- "Plan the next feature"`. You can also use `npx @haeram/gusta@latest` in place of `gusta`.

- **Chat inside GUSTA.** Select `claude` or `codex` to keep follow-up questions in the same terminal. Press Ctrl+G to consult both agents, ask them to cross-check reports or share results with the coordinator. Use `gusta run` for the provider’s own interface.
- **Manage a team.** In the Ctrl+G menu, select tasks, choose workers and reviewers, and set a dispatch limit. Review each proposal before approving it. Use `gusta work monitor` to see progress and pending questions after closing chat.
- **Open a development tool.** Choose an installed CLI from `claude`, `codex`, `agy`, `copilot`, `gemini` and `opencode`.
- **Open GUSTA’s built-in chat.** Use `google` with your signed-in `agy` account or [`openrouter`](docs/cli.md#openrouter-연결) with an API key and model. Both coordinate research, implementation and review for existing tasks.
- **Delegate work.** Every conversation can use the [same work commands](docs/cli.md#여러-에이전트에-맡기기). Automatic execution and fallback use Claude Code and Codex in the order set by `agents`. Select Google or OpenRouter explicitly for each assignment.

### Change a setting for one project

Each key uses the **project setting, then your global setting, then the package default**. Run `gusta config` to see each value and its source. Select Codex for this project, check the value, then restore inheritance.

```bash
gusta config set orchestrator codex
gusta config get orchestrator
gusta config unset orchestrator
```

Global settings live in `~/.config/gusta/SETTINGS.md` (`$XDG_CONFIG_HOME/gusta/SETTINGS.md` if set). Project settings live in `spec/SETTINGS.md`.

### Try the built-in chat

In the built-in chat, try `/board` to view tasks or `/scout claude,google --context README.md What is missing from setup?` to preview [parallel research](docs/cli.md#여러-에이전트에-맡기기). Review what will be shared, then type `/approve` to run once or `/cancel` to discard. You choose workers independently of the coordinator.

For model and permission recommendations for your chat, run `npx @haeram/gusta agents` in a terminal.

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
