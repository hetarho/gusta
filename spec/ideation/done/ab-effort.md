---
gusta-kind: ideation
---
# IDEATION ab-effort
> st:converted@261227 | stage:3 | A comparison runs on the tool, model and effort the owner named, and an option that will not apply is refused before a session starts

## vision
A send-issue report of 261227 (version 0.26.5, checked against 0.26.8): the owner asked for prototype variants on one tool, one model and the highest effort. `vibe ab run` refused `--effort` as an unknown option. With `--difficulty hard` the run started, a notice on stderr said the tool runs at its own setting and the difficulty was not applied, and the sessions ran with no effort given. The coordinator learned it from the child process arguments, stopped the run and started again (about 3 minutes lost, one wrong statement to the owner).
The report's second finding: a `CLAUDE_CODE_EFFORT_LEVEL` exported by the caller reaches a variant session the CLI gave no effort, and no skill document says so.

## explored
- [o] A coordinator pins the effort of a comparison (`vibe ab run`, `vibe ab start --scaffold-prompt`) under the rules a scout's effort pin has, and the combination of the comparison keeps it ← ARCH-15 lets a scout's effort be pinned and already names efforts among what an explicit pin compares
- [o] The result of a comparison run shows the tool, the model and the effort each session was given ← the coordinator read process arguments to learn it
- [x] A line in prototype.md about the exported environment value ← the effort pin replaces the workaround
- [o] A difficulty a coordinator names for a tool at its own setting is refused before any session starts, for a scout and a comparison alike ← the owner chose it on 261227 over refusing the comparison alone and over keeping the notice; one option behaves the same in every command
- [x] Refuse the comparison alone ← not chosen; the same option would behave differently per command
- [x] Keep the notice and add it to the result ← not chosen; the coordinator still learns it after the sessions ran

## shape
- Stages 2 and 3 are skipped: a CLI contract has no screen to compare.

## views
- -

## prototype
- -

## domains
- [o] ARCH: ARCH-15, the effort pin of a comparison, what its result shows and a named difficulty at the tool's own setting →ARCH-15

## open
- -
