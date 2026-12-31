<a id="yammy로-제안-받기"></a>

# How a Yammy run works

[한국어](self-improve.ko.md) · [README](../README.md) · [Workflow](workflow.md)

Curious what an agent would change about your product? Start a Yammy run with no brief, or point it at a rough spot. A planning agent takes your seat in a conversation with the coordinator. Together they explore an idea and build something you can try. You can watch them work or come back when they have a proposal.

**Nothing is adopted until you say so.** You can try Yammy whenever you like. It’s optional.

## Start a run

- **Claude Code and Codex.** Enter `/gusta-yammy` in Claude Code or `$gusta-yammy` in Codex. In Antigravity (`agy`) and other tools that read [shared skills](install.md), invoke `gusta-yammy` in the current conversation.
- **VS Code and GUSTA terminal chat.** Choose a coordinator with **Edit** or **Bypass** access. In VS Code, click **Yammy** in GUSTA Chat and send. In terminal chat, enter `/gusta-yammy`.
- **Web client.** Click **Yammy now** in a room. Check the time limit and scope, and add a focus if you like. You can also send `/gusta-yammy <focus>` in the room.

For example, in Claude Code, try either of these requests.

```text
/gusta-yammy
/gusta-yammy 2h level:ux Look at the wait while a page loads
```

A project can have one run at a time. The defaults are `yammy-hours` (2 hours) and `yammy-level` (`product`). Overrides apply to this run alone. Each run uses provider quota for up to its time limit.

The web client starts a fresh conversation for each proposal. All proposals share the deadline set at the start. Elsewhere the run ends after the first proposal, even if there’s time left.

## Schedule runs

`yammy-interval` defaults to `off`. Scheduled runs require the always-on server (`gusta vps`). Without it you can still start a run yourself.

Set a positive whole number of hours or days, such as `6h` or `3d`, in the web client’s project settings or with `gusta config`. Enabling an interval authorizes each scheduled run to use provider quota for up to `yammy-hours`. Use the first command to run daily and the second to stop scheduling.

```sh
gusta config set yammy-interval 1d
gusta config set yammy-interval off
```

The server skips a start if a run is active, a proposal awaits your reply, or no allowed account has quota left. If the last run found nothing, it waits for the `land` branch to change. After downtime it starts at most one overdue run.

## Review a proposal

For a screen, the agents discuss the idea and compare two wireframes. If a question needs a working prototype, the planning agent can ask for a Showcase with two variants and request revisions. For changes without a screen, you get a branch and measurements from the same command before and after the change.

A finished proposal tells you what changed, why, where to try it and what still needs work. If the agents find nothing worth proposing or have to stop, they explain why.

The planning agent’s choices are provisional. Until you adopt a proposal, the project’s decisions, tasks and code on `land` stay untouched. Ask for changes in the conversation, or adopt a proposal to continue planning. A change without a screen becomes a task that references the branch. If you decline, GUSTA records your reason. The agent needs new evidence to propose the same idea again.

On the web, the next proposal can start while you consider the last one. The run ends at the deadline or earlier if any of these apply.

- The planning agent has nothing to propose.
- All allowed accounts run out of quota, or an error stops the run.
- You click **Stop all**.
- Less than 20 minutes remain for the next proposal.
- Three proposals in a row end because the agents need your answer or the conversation repeats itself or runs too long.

## Take over or stop

Send a message in a proposal’s conversation to take it over. The planning agent leaves that conversation for good and the deadline no longer applies to that conversation. Reading the conversation, wireframes or Showcase leaves the agents in control.

- **Web.** After you take over, the run can continue in a new conversation. **Stop this proposal** skips to the next one if time allows. **Stop all** ends the run from the active conversation or the progress panel. Proposals awaiting review and conversations you’ve taken over stay available.
- **VS Code.** Sending a message gives you control immediately, even if delivery waits for the current response to finish. To interrupt, click **Stop**.
- **GUSTA terminal chat.** The terminal ignores typing during a response. Wait for it to finish or press **Esc** to interrupt the work before you type.

You can also tell the coordinator to stop in the conversation.

## Choose the scope

Each `yammy-level` includes the levels above it.

| Level | What it adds | What to check |
|---|---|---|
| `performance` | Speed and resource use, with behavior and appearance unchanged | Time, resources and results under the same conditions |
| `quality` | Code structure, tests and internal error handling, with no visible change | A reproduction and regression checks |
| `design` | Layout, color, type and motion on existing screens | Before and after views |
| `ux` | Steps, copy, feedback and states in existing features | A user scenario and its success criteria |
| `product` (default) | New or changed features that serve the product’s purpose | The problem, expected benefit, alternatives and risks |

Moving a filter takes `design`. Removing a step to apply it takes `ux`. Adding a new rule for what it filters takes `product`. No level lets the planning agent authorize a deployment, delete data or decide privacy or security policy.

## Candidates saved by earlier versions

A candidate is a result saved by an earlier version. Asking to see or choose candidates opens the saved work without starting a new run.

```text
/gusta-yammy Show saved candidates
/gusta-yammy Apply only candidates 2 and 4 from the list I just saw
```

Open [Choices](choices.md) in the terminal or VS Code to save a selection. On another device, open the same repository and click **Refresh**. Saving a selection leaves the project unchanged. Ask separately to verify or apply it. GUSTA cleans up copies only for candidates that reached the target branch.

### Apply or deploy a selection

Compare the effect, evidence, risks and commit SHA of each candidate. If a SHA changes, confirm the selection again. `gusta vibe yammy pick` prepares only the selected changes in a fresh worktree based on the current tip of `land`. A conflict stops the process. GUSTA checks the changes there.

When you ask to apply them, `gusta vibe integration finish --tag <new-tag>` merges the session into the integration branch. If other sessions are active, the last one handles final checks and landing. Request `--now` only if you also want to land other work already merged there.

With `land-via: pr`, GUSTA opens a pull request. In merge mode with `push: false`, use `--no-push` for a local merge. If there’s a separate `deploy` branch, it moves only on request. Deployment stops if the deployment base differs from the selection’s base or `land` has moved past the verified commit. Without a separate `deploy` branch, `land` is the release branch.

See the [CLI commands (Korean)](cli.md#yammy), [Yammy skill (Korean)](../skills/gusta-yammy/SKILL.md) and [candidate selection skill (Korean)](../skills/gusta-self-improve/SKILL.md).

## Delegate pull requests with `/gusta self-improve-remote`

Use this separate workflow to find slow code, costly tests, repeated failures or rework in code and run logs. For example, you can give the coordinator this request.

```text
/gusta self-improve-remote Look for slow tests and repeated work.
Measure small fixes that preserve behavior, have a separate session review them,
and open a pull request on an improvement branch.
Bring changes to accuracy, public contracts or test coverage back to me with evidence and alternatives.
```

The project’s ARCH decision records the scope and budget. Its agent instructions say when to start. Within that delegation, the coordinator can measure, create a task, implement, get an independent review and open a PR without asking again for each fix. Reducing accuracy or sample size to gain speed doesn’t qualify. Automatic merging requires separate authorization and all branch protections and required checks.

By default the coordinator looks for one new problem at least 24 hours after the last discovery cycle ends, when your work finishes or an idle session starts. The default limits are 60 minutes per cycle, 120 minutes per day and 15 minutes per command. Your budget takes precedence. If review, permissions or time are missing, the coordinator leaves a draft or review notes.

Installing the skill starts no background process. Running outside a session requires a connected scheduler, CI job or agent runner. The coordinator reports if none is connected. `gusta vibe loop` exits when it runs out of tasks.

Each problem has a JSONL experiment log. `gusta vibe yammy journal --file <name.jsonl>` syncs it with `refs/gusta/journal/<name.jsonl>` on the remote. If each copy has attempts missing from the other, both stay unchanged. See the [operating policy (Korean)](../skills/gusta-self-improve-remote/references/operation.md) and [experiments (Korean)](../skills/gusta-self-improve-remote/references/experiments.md).

<a id="큰-개선을-측정해-고르기--gusta-improve"></a>

## Measure a larger change with `/gusta improve`

Call this skill yourself when a change is broad or its benefits are uncertain. Allow time and provider quota for repeated runs.

1. Name a target or choose from `gusta vibe observe show`, pending review findings and parked items. Set the run count (variants × repetitions) and time limit.
2. The agent tests two or three hypotheses against one representative task. It first screens them with measurements that need no model, such as bytes read or check duration.
3. The agent puts the baseline and variants in separate worktrees. It measures baseline variation first, then uses `gusta vibe ab bench` to alternate runs of the same task. Compare token use, elapsed time and acceptance results. Differences smaller than baseline variation and results with failed or incomplete checks are inconclusive.
4. Choose from the comparison table. The agent records the evidence in a review document. `gusta-sketch` turns your choice into tasks. The experiment itself applies no changes.

<a id="평소-작업에서-재료-모으기--settings-observe"></a>

### Collect observations during everyday work

`observe` defaults to `false`. With `observe: true`, a session records a slow check, repeated dead end, misleading document or hard-to-read file with `gusta vibe observe add --text '…'` and continues. The CLI records time and tokens for the loop units and work sessions it starts. These records stay in the local Git runtime directory and omit prompts and source code.

`gusta vibe observe show` summarizes notes, costly or unusual sessions and slow task checks. It also shows waits between requests in Claude loop units. Those waits are recorded even when `observe` is off.

For older projects, see [FORMAT migration (Korean)](cli.md#기존-프로젝트-이관).
