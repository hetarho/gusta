# How GUSTA works

[한국어](workflow.ko.md)

## The idea in brief

GUSTA is a kit for product engineers. Tell it what you want with `/gusta <wish>`. You choose how the feature should work. GUSTA writes down the decision and turns it into tasks with acceptance criteria. Run `/gusta` on its own to build what’s left.

Use `/gusta` in Claude Code and `$gusta` in Codex. Antigravity (`agy`), Copilot, Gemini, OpenCode and Cursor can also read the shared skills. See the [install guide](install.md) for setup.

## From a wish to working code

1. **Say what you want.** In chat, enter `/gusta Let me filter the list by date`.
2. **Look and choose.** Compare the layouts. For example, would you keep the date picker above the list or put it inside a filter menu?
3. **Keep the decision.** Suppose you choose the picker above the list. GUSTA records that choice in the spec and writes a task. One way to check it is to pick a date and confirm that only entries from that day remain.
4. **Let GUSTA build it.** Run `/gusta`. The agent reads the task and the decisions behind it, changes the code and runs the relevant checks.
5. **Look at the result.** Read what passed and what went unchecked. Try the filter on a date with entries, then on one with none.

## What GUSTA shows and what you choose

When a request changes what a screen shows, GUSTA shows you two wireframes without waiting for you to ask. Pick one, combine parts or discard both.

If a drawing leaves a question open, such as how quickly the list updates, GUSTA proposes working code prototypes. Building them uses your provider quota, so GUSTA waits for your approval before starting. The prototype you pick stays on a separate branch as a reference for implementation.

Use `/gusta config ab-mode` to choose how GUSTA builds the next comparison.

| Mode | How the options start |
| --- | --- |
| `speed` | All start together and work independently. |
| `balanced` (default) | All start together and share selected code excerpts. |
| `tokens` | Options share the same excerpts. An option that also reuses a new file from another waits for that file. The others start right away. |

## What’s in `spec/`

You can start a new chat without explaining the filter again. The project keeps the decisions and the work in files.

| Path | What to look for |
| --- | --- |
| `STATE.md` | What’s in progress and what’s next |
| `SETTINGS.md` | Project settings, including branch and push rules |
| `ssot/` | Current decisions and why they were made |
| `tasks/` | Work to do and how to check it. Completed tasks and their results move to `tasks/done/`. |

## Run the remaining work

Run `/gusta` again to pick up unfinished tasks. GUSTA follows dependencies and skips work another session has claimed. It records reversible decisions in your inbox. If a task needs a decision about billing, data deletion, privacy or security, GUSTA sets it aside and continues with other work.

When you return, check the summary and your inbox for anything that needs your attention. See the [install guide](install.md) and [branching and verification (Korean)](branching.md) for where changes land and what gets pushed.

## Adjust a screen as you look at it

With the app open, enter `/gusta design-mode` and describe the change. For example, ask to move the date picker closer to the list. Watch the screen update and ask for adjustments. When you say you’re done, GUSTA checks the changes, commits them together if the checks pass and updates the spec as needed.

## Where to read more

- The [workflow reference (Korean)](workflow-reference.ko.md) covers the full directory tree, commands and settings.
- [Unattended runs (Korean)](autopilot.md) explains how to set limits and resume work.
- [Yammy](self-improve.md) proposes improvements and applies only the ones you adopt.
