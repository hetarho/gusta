---
gusta-kind: ideation
---
# IDEATION session-steer
> st:converted@261224 | stage:3 | The owner puts a prompt straight into a session that is working

## vision
The owner: "a feature to put a prompt straight into a session in progress is needed". Then: "the project's orchestrator must be reachable. Unless the CLI itself holds the message, it must reach it at once. Now there is a Waiting mark with Withdraw and it keeps waiting, so we cannot talk."
The owner means the Chat coordinator of a project room.

## explored
- [o] A Chat message waits only for the reasons the tool or the turn's kind gives ← ARCH-13 already passed messages into a working Claude turn, but a session open after its answer, a starting or closing turn and an earlier waiting message made messages wait
- [x] A prompt into a delegated session the CLI started (loop unit, worker, reviewer) ← the owner meant the coordinator
- [x] Codex and agy Chat turns take a message during the turn ← not asked; ARCH-13 counts them as tools that do not until a measurement shows otherwise

## shape
- Most likely cause, read from code and one session log: the Claude turn closes its input at the first result, while the process stays open for background work such as a loop it started. Every message then waits until the process ends.

## views
- -

## prototype
- -

## domains
- [o] ARCH: ARCH-13 (when a message is passed and when it waits) →ARCH

## open
- -
