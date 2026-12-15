# GUSTA

**English** | [한국어](README.ko.md)

> *Gustum usque sere, tuum aperi.*
> Cultivate your taste continuously, and open yours to the world.

**A Spec-Driven Development (SDD) framework for code curators — cultivate and exhibit your taste.**

AI now drafts the plan, writes the code and runs the checks. What is left for people is deciding **what stays**: what goes in and what is left out, which decisions to accept and which to send back. That choice is what shapes a product. GUSTA treats the developer not as a coder but as a **curator** who grows a sense of taste and selects and arranges good specs and good code. AI makes the proposals, the implementation and the verification; you choose. Plan it well up front, and the rest runs by itself.

*Gusta* is Latin for "taste! savor!", and in Spanish *me gusta* means "I like it" — the first letters of the motto spell G·U·S·T·A. GUSTA is an SDD framework that turns your own taste and standards into a system: Agent Skills for Claude Code and Codex that grow an idea into a spec and carry it through **requirements → design → task plan → implementation → verification**, each step's output becoming the next step's input. The npm package is only the way those skills are installed and kept in sync across your projects.

## Why GUSTA?

- **The spec is the first-class document.** Decisions live in the SSOT, progress in STATE, implementation plans in tasks — and they change before the code does. A planning gap found mid-implementation goes back to the spec instead of being settled silently in code.
- **AI makes, you choose.** `/gusta sketch` shapes an idea with you in conversation — all your requirements at once or one line to start — puts a recommendation on every gap, and turns what you decide into spec documents and tasks. When a choice is easier to see than to describe, it draws wireframes or builds coded prototypes for you to pick from. `/gusta start` then runs those tasks without asking: it takes the recommendation at each decision point and leaves the question, with the answer it picked, in a **decision inbox** you review when you are back. Changes to result meaning, public contracts or verification scope are proposed, never applied on their own.
- **Plan up front, then walk away.** `vibe loop` starts a fresh session for every unit, so context never piles up; the conversation you started only delegates and judges. Each task runs only impacted unit tests and fast checks; the full suite, push and CI run once at a final gate whose length is measured, not guessed. Automated E2E exists only at production and runs only in CI.
- **Choose with your eyes.** Sketch draws many quick wireframes from your project's own UI components before any code. When feel or speed decides, it builds 2–6 variants in real code in parallel, one port each, and keeps the one you pick as a reference branch for the tasks. Design mode edits code as you talk while you watch the screen.
- **Small footprint.** Sessions read a brief of just the decision blocks a task depends on. Works with Claude Code and Codex in any Git project — Python, Flutter, Go, not only Node — and `npx` leaves no `node_modules` behind.

## Quick Start

**1. Install.** In your project ([npm](https://www.npmjs.com/package/@haeram/gusta)):

```bash
npx @haeram/gusta@latest install    # the same command updates later
```

Or open the project in Claude Code or Codex and paste:

```text
Install the GUSTA skill set in this project. Don't add it as a dependency; run it with npx.
First check the plan and conflicts with `npx -y @haeram/gusta@latest install --dry-run` against the project's actual skill directories.
If it conflicts with existing skills, don't overwrite them — tell me.
Otherwise install with `npx -y @haeram/gusta@latest install`, then verify with `npx -y @haeram/gusta@latest check`.
If the sandbox blocks npm or access to skill directories such as `.codex`, request approval for the affected command and retry.
If approval is unavailable, give me the three commands to run from the project root in my local terminal.
```

**2. Start a new session** so the agent discovers the installed skills.

**3. Plan, then start.**

```text
/gusta let's build a tag feature           ← say what you want: it recommends a skill, you pick
/gusta sketch let's build a tag feature    ← plan: idea → wireframes → prototype → spec docs and tasks
/gusta start                               ← run those tasks unattended
/gusta start T012 T013 within 4 hours      ← a task scope and a time limit
/gusta start send reminders once a day     ← a change request: update the spec and tasks, then build it
```

`/gusta sketch` shapes an idea through conversation in four stages, and any of them can be skipped:

1. **Idea** — talk it wide, then narrow it. Requirements given all at once get an interpretation table showing how each line was read — decided, a gap with its recommendation, a conflict with an existing decision, sensitive (left `[?]` until you say) — and only those are asked about.
2. **Visualize** — many quick wireframes drawn with your project's own UI components and design tokens, served on one local port. The ones you keep are committed under `spec/ideation/<slug>/`.
3. **Prototype** — variants built in real code in parallel, one port each, compared side by side. The one you pick becomes a reference branch `sketch/<slug>`, pushed to the remote but not merged into your checkout; tasks that build on it cite it.
4. **Document** — spec documents (ARCH, SSOT) and tasks, pushed as a spec-only commit to the planning branch.

Every round opens with a progress line, and at the end of a stage you choose: keep going, move to the next stage, skip ahead, or stop. A stage is saved to `spec/ideation/<slug>.md` only when it ends, so on another device `vibe plan-sync` and then `/gusta sketch <slug>` resumes after the last finished stage. What you put off ("fine, but let's think about it later") is kept there too. Sketch changes no product code, and on a new project it sets up `spec/` and the architecture first.

`/gusta start` asks nothing. It shows the run — target tasks, order and parallelism, deadline, verification gates, land/push settings, tasks held by other sessions and devices (skipped — work they have not pushed yet shows too) and the inbox count — and starts `vibe loop`. That conversation never implements, plans or repairs: a fresh session does each unit, repairs included, and the conversation waits and judges the receipt. The run commits per task and lands finished work once at the end, as `spec/SETTINGS.md` says (no push by default). With a change request, the first unit updates the SSOT and makes the tasks (what your request states is your decision; gaps get the recommendation and an inbox line), and the run implements, verifies and lands them the same way. With no request and no runnable tasks it stops and points you to `/gusta sketch`.

Open that conversation in a permission mode that raises no prompt: nobody is there to answer one after you leave. `gusta agents` prints the option for each installed tool — auto, where a reviewer model answers approvals, or bypass on an isolated machine. [Why](docs/workflow.md#대화의-권한-모드).

## Core Concepts

### Flow

| Step | You | GUSTA |
| --- | --- | --- |
| `/gusta sketch` | Say what you want, answer the few open questions, pick among wireframes or prototypes when it must be seen | Shapes the idea stage by stage, writes ARCH/SSOT and tasks, pushes them to the planning branch, keeps deferred ideas in `spec/ideation/` |
| `/gusta start` | Nothing — you can leave | Runs the tasks unattended, decides with the recommendation, commits per task, runs the final gate and lands once |
| Back | Review the decision inbox and report | Confirmed lines are removed (`/gusta start clean up the inbox`); to change a decision, run `/gusta sketch` |

A run never waits for you. It parks only billing, data deletion, privacy and security policy, and anything hard to undo or reaching outside the project (force push, branch deletion, deploy/publish), and moves on to other tasks.

### The `spec/` folder

| Path | Holds |
| --- | --- |
| `STATE.md` | The control tower: settings, SSOT revisions, task board, next |
| `FORMAT.md` | Compact notation rules for every spec document |
| `SETTINGS.md` | Optional package settings (branch strategy and more); missing keys use defaults |
| `ideation/` | Sketch progress per finished stage, kept wireframes and ideas you deferred; `done/` keeps those later converted to SSOT |
| `ssot/` | Per-domain single source of truth — decisions and reasons only, versioned by `rev` |
| `tasks/` | Remaining tasks; `done/` archives finished ones as history |
| `review/` | Optional code and self-improvement findings |
| `reports/` | Optional `/gusta start` run reports |
| `kits/` | Optional installed toolkits: the install record, the answers fixed at install and the kit's files |

Running sessions and their claims, the decision inbox, finished tasks not landed yet and the log are not in `spec/`: they live in `SESSIONS.md` on a coordination branch of its own (named `gusta` by default). It shares no history with the code, is never merged into a working branch, and only the `vibe` commands read and write it. Worktrees of one clone see each other at once; with a remote the CLI pushes that branch alone, so another machine sees work whose code is not pushed yet ([coordination branch](docs/branching.md#조정-브랜치)).

Spec documents are written in compact English; interviews, questions and reports use your language.

### One entry — `/gusta`

`/gusta <request>` (`$gusta` in Codex) is the one command you type: it recommends the fitting skill, with its reason and alternatives, and runs the one you pick. `/gusta <name> …` runs that skill without asking, and `/gusta` alone recommends from the state.

| `/gusta <name>` | When |
| --- | --- |
| `sketch` | Build or change something, decided in conversation: idea → wireframes → coded prototype → spec docs and tasks |
| `start` | Run unattended: the planned tasks, a task scope or time limit, a change request, a small fix, inbox cleanup |
| `design-mode` | Adjust the live screen as you talk; tests and one commit only when you say the design is done |
| `review-code` | A code review: prioritized refactoring proposals; you adopt, no code is changed |
| `doc-review` | Tidy SSOT documents without changing what they mean |
| `create-narrative` | The whole spec told as a story; no new decisions |
| `improve` | A large or risky improvement, such as a big refactor: variants run the same task (`vibe ab bench`), compared by tokens, time and passing checks; your pick goes to planning |
| `self-improve` | Find and fix on its own, locally and without a PR: your session approves the proposals, and reviewed changes join the shared verification and integration |
| `self-improve-remote` | Find and fix on its own, as a PR, within a scope and budget you delegate once: measured, implemented, independently reviewed |
| `create-toolkit` | Package what this project learned the hard way, the lessons you pick, so another project implements it in one pass ([Toolkits](#toolkits)) |
| `init` | First settings: only the unset ones (branch strategy, version bumps, the gusta block in CLAUDE.md/AGENTS.md, AI tools) |
| `preference` | Show `spec/SETTINGS.md` as a table, or change only the values you name |
| `update` | Update the package: reinstall the skills, migrate `spec/`, check project rules, land the verified update |
| `send-issue` | Report a skill problem: reviews how GUSTA behaved this session and, once you confirm, files anonymized findings on [hetarho/gusta](https://github.com/hetarho/gusta/issues) |

The 21 `gusta-*` skills behind the entry are internal. Claude Code hides them from the `/` menu, and a typed `/gusta-<name>` no longer runs. Codex cannot hide a skill, so its picker still lists all 22. `/gusta` never recommends seven steps the skills above call, and runs one only when you name it: `create-architecture`, `create-ssot`, `update-ssot`, `create-task`, `implement-task`, `review-task`, `manage-work`.

### CLI essentials

```bash
npx @haeram/gusta@latest install            # install or update the skills
npx @haeram/gusta check                     # installed skills match the package
npx @haeram/gusta agent-block               # refresh the gusta block in CLAUDE.md/AGENTS.md (only when agent-block is true)
npx @haeram/gusta lint                      # spec/ follows the FORMAT invariants
npx @haeram/gusta vibe status --tag k3f9    # other devices' sessions, remaining work, suggested route
npx @haeram/gusta vibe sketch serve tag-filter   # serve the wireframes in .tmp/sketch/tag-filter/ on one local port
npx @haeram/gusta vibe brief T012           # the decision blocks a task depends on
npx @haeram/gusta vibe loop --tag k3f9 --json    # unattended run: a fresh session per unit, on its task's run: within SETTINGS agents
npx @haeram/gusta vibe push                 # land finished work as spec/SETTINGS.md says
npx @haeram/gusta vibe settings --set usage-measurement=true  # opt in to local token/cache reports (default false)
npx @haeram/gusta work run --work feature --json  # parallel workers with a reviewer, each routed by its task's run:
```

Usage measurement adds no model calls. Enabled adapter runs print a completion summary and save local JSON; unknown usage stays unknown. Host/native sessions require a separate scoped report. Cache hits alone do not establish savings, and reported USD is not subscription quota. See [measurement scope and accounting](docs/usage-measurement.md).

### Toolkits

A toolkit is a folder with a `toolkit.json` manifest and task templates without IDs — a packaged piece of work that `/gusta start` runs unattended once it is installed.

```bash
npx @haeram/gusta toolkit add ./sample-kit --answers answers.json   # install: tasks, spec/kits/<name>/, one planning commit
npx @haeram/gusta toolkit status                  # versions, each task's state, outputs, secrets present, spend against cap
npx @haeram/gusta toolkit update ./sample-kit     # a newer version: only tasks not started are rewritten
npx @haeram/gusta toolkit remove sample-kit       # drop its not-started tasks, keep started and finished ones
npx @haeram/gusta toolkit harvest --match <word>  # author: where this project's finished work was corrected or leaned on, and what its sessions decided against (read-only); --ref <decision ID> once you know it, no scope = one row per domain
npx @haeram/gusta toolkit manifest                 # author: every toolkit.json key, the template sections and the placeholders
npx @haeram/gusta toolkit lint ./sample-kit --source .   # author: manifest, templates, placeholders, unfilled scaffold slots, and nothing of the source project (IDs, paths, name) left in the package
npx @haeram/gusta toolkit verify ./sample-kit     # author: install into a copy of the kit's sample project and run it to the end
```

A toolkit is written with `/gusta create-toolkit`. It does not copy finished tasks: it turns the trial and error into lessons — what was tried first, why it failed, what works now, the check that catches the mistake — and writes new tasks a first-time session can follow without repeating it. Lint reads each file alone, so a draft that passes is then read by a fresh session that has only the package, until nothing blocks an implementing session (a missing input, two places that disagree, an instruction that cannot be followed); `toolkit verify` is the real run, in the sample project the package carries.

`add` asks the kit's intake questions once — at a terminal, or from `--answers` — and fixes the answers in `spec/kits/<name>/INTAKE.md`, so unattended sessions read them instead of asking. Task numbers come from the planning branch's reservation, never from the local maximum. Secret values never enter the repository: they stay on the device in `<config home>/gusta/secrets/<project key>/<name>.env`, and the spec records only each variable's name and whether it is provided. An unattended loop hands the value to its unit sessions as an environment variable only; when a unit writes the value into the repository, committed or not, that work is set aside on a local ref of this device and its task is parked — nothing of it is pushed or landed. Once a kit reaches a secret's `spendCap`, no more of its tasks start. Selling, payment and licensing are not GUSTA's: the manifest's `commerce` is shown as written, and an optional `hooks.license-check` command may refuse the install (`gusta toolkit --help`).

## Docs

The detailed guides are written in Korean.

| Guide | Covers |
| --- | --- |
| [Workflow](docs/workflow.md) | Philosophy, core principles, every skill, the `spec/` layout, sketch (four stages, prototypes), start, design mode, settings |
| [Branching & verification](docs/branching.md) | `land` · `land-via` · `push` · `deploy` · `plan` · `version`, the coordination branch (`coord`), verification tiers and the final gate |
| [Autopilot](docs/autopilot.md) | Long unattended runs with `vibe loop`, decision briefs with `vibe brief` |
| [Parallel work](docs/parallel-work.md) | Work groups, lanes, multiple sessions, workers and reviewers |
| [Self-improvement](docs/self-improve.md) | `self-improve`, `self-improve-remote`, `improve` |
| [CLI](docs/cli.md) | Install options, every command, migrating existing projects |
| [Contributing](CONTRIBUTING.md) | Developing this repository and releasing |

Version history is in the [CHANGELOG](CHANGELOG.md); earlier design notes are in [docs/history](docs/history/).

## License

[MIT](LICENSE)
