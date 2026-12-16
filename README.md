# GUSTA

**English** · [한국어](README.ko.md)

> ***G**ustum **u**sque **s**ere, **t**uum **a**peri.*
> Cultivate your taste continuously, and open yours to the world.

GUSTA is a **kit for product engineers**, the people who build products. AI makes several options and puts them in front of you. You choose. Start with either of two skills, `/gusta` or `/gusta-yammy`.

Use the skills in Claude Code or Codex. In the [terminal](#coordinate-multiple-tools-from-the-terminal), Google and OpenRouter can coordinate research, implementation and review for existing tasks.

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

By default, Yammy spends **up to two hours** looking for performance improvements. The 30-minute limit above applies to that run only. Use `/gusta preference yammy-hours 1` to set a one-hour default or `/gusta preference yammy-level quality` to include bugs and maintainability.

## Install

To install the skills, you need Git, Node.js 20+ and either Claude Code or Codex. Run these commands at the root of your repository. The project can use any language.

```bash
npx @haeram/gusta@latest install
npx @haeram/gusta@latest check
```

Review and commit the installed skills in `.claude/skills/`, `.codex/skills/` and `.codex/gusta/` along with `.gusta-lock.json`. GUSTA starts implementation in a separate Git worktree, so it needs those files in Git.

Open a **new chat** and start with `/gusta`. Codex lists only `$gusta` and `$gusta-yammy`. To select a step, type its name after `$gusta`, for example `$gusta sketch`.

Before your first run, [check the permissions and remote settings](#check-the-defaults-before-you-run). For an existing installation, use `/gusta update` to update the skills and migrate the spec.

## Check the defaults before you run

Run `/gusta preference` to see the current settings. The commands below update `spec/SETTINGS.md`. Run `/gusta preference` again to verify the change.

| Setting | Default behavior | How to change it |
| --- | --- | --- |
| Permissions | Unattended coding sessions use `permission-mode: bypass`. They can run commands without approval or a sandbox, independently of your chat settings. | Restrict permissions with `/gusta preference permission-mode acceptEdits`. |
| Remote branches | Even with `push: false`, GUSTA pushes completed work and reviewed Yammy candidates to separate remote branches. This can trigger CI. | In merge mode with `push: false`, disable these copies with `/gusta preference session-push false`. |
| Automatic use | Optional instructions in `CLAUDE.md` or `AGENTS.md` ask the agent to use GUSTA for project changes and answer questions directly. | Make GUSTA opt-in with `/gusta preference auto-call false`. |

**Turning off work branch uploads** still allows session records and specs to sync. [Planning commits can go directly to the integration branch](docs/branching.md#브랜치-전략).

### Coordinate multiple tools from the terminal

When you invoke a skill, your current conversation coordinates the work. For a terminal session, [select one coordinator](docs/cli.md#조정자-선택). `claude` and `codex` open the installed skill. With `google` or `openrouter`, the built-in chat can inspect existing tasks and delegate research, implementation and review without installing skills.

To use your Google subscription, open `agy` and sign in to the [Antigravity CLI](https://antigravity.google/docs/install/?tab=cli), then run the commands below. For [OpenRouter](docs/cli.md#openrouter-연결), set the API key and model and choose `orchestrator=openrouter`.

```bash
npx @haeram/gusta vibe settings --set orchestrator=google
npx @haeram/gusta run --dry-run
npx @haeram/gusta
```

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
