# GUSTA

**English** · [한국어](README.ko.md)

GUSTA is a set of skills for spec-driven development in **Claude Code and Codex**. Plan a feature in chat, then let the agent implement and test it. Decisions and tasks live in `spec/` alongside your code, so you can pick up the work in a new session.

## Install

You need Git, Node.js 20+ and either Claude Code or Codex. Run these commands at the root of your repository. The project can use any language.

```bash
npx @haeram/gusta@latest install
npx @haeram/gusta@latest check
```

Review and commit the installed skills in `.claude/skills/`, `.codex/skills/` and `.codex/gusta/` along with `.gusta-lock.json`. GUSTA starts implementation in a separate Git worktree, so it needs those files in Git.

Open a **new chat**. The examples use Claude Code syntax. Codex lists only `$gusta` and `$gusta-yammy`. To select a step, type its name after `$gusta`, for example `$gusta sketch`.

Before your first run, [check the permissions and remote settings](#check-the-defaults-before-you-run). For an existing installation, use `/gusta update` to update the skills and migrate the spec.

## Plan a feature, then build it

Describe the feature in a sentence. GUSTA creates `spec/` if it doesn't exist yet.

```text
/gusta I want to filter the list by date.
```

Should the filter offer presets like “Today” or let people pick a date range? GUSTA helps you decide, with wireframes or prototypes if useful. It saves the decisions in `spec/ssot/` and the implementation plan in `spec/tasks/`. Planning leaves your product code untouched.

Once you have a plan, **preview the task list** with `npx @haeram/gusta board` in a terminal. Use `/gusta init` in chat to choose an agent and branch strategy if you haven't already.

| In chat | What happens |
| --- | --- |
| `/gusta` | **Runs the remaining tasks** or explains what's blocking them. |
| `/gusta Implement the date filter now` | Updates the spec, then runs only the tasks for this request and their unfinished prerequisites. |
| `/gusta review-code` | Proposes improvements for you to review without editing code. |

GUSTA checks and commits each task, then runs the project's integration checks. The report shows what passed, what went untested and where the commits ended up. Run `npx @haeram/gusta vibe inbox list` to review the agent's decisions and anything it left for you, such as an unresolved data deletion policy.

## Let Yammy find improvements

```text
/gusta-yammy Look for performance improvements for 30 minutes
/gusta-yammy Show me the candidates
/gusta-yammy Apply only option 2
```

Yammy tries each idea on its own branch. Compare the evidence and test results, then choose which changes to integrate. Asking GUSTA to find work on its own also starts Yammy.

By default, Yammy spends **up to two hours** looking for performance improvements. The 30-minute limit above applies to that run only. Use `/gusta preference yammy-hours 1` to set a one-hour default or `/gusta preference yammy-level quality` to include bugs and maintainability.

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

## Guides

The detailed guides are in Korean.

[Workflow](docs/workflow.md) · [Branches and verification](docs/branching.md) · [Unattended runs](docs/autopilot.md) · [Parallel work](docs/parallel-work.md) · [Yammy](docs/self-improve.md) · [CLI](docs/cli.md) · [Toolkits](docs/cli.md#툴킷) · [Usage measurement](docs/usage-measurement.md)

[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [MIT license](LICENSE)
