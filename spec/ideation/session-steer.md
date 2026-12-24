---
gusta-kind: ideation
---
# IDEATION session-steer
> st:open@261224 | stage:0 | The owner puts a prompt straight into a session that is working

## vision
The owner: "a feature to put a prompt straight into a session in progress is needed". Asked while three loops ran for hours from one Chat conversation.
Which session is meant is not settled yet.

## explored
- [?] A Chat conversation whose turn works ← ARCH-13 already passes the owner's message into a working Claude turn (T169 to T174, in 0.25.8). Codex and agy make the message wait until the turn ends.
- [?] A delegated session the CLI started: a loop unit, a work worker or a reviewer ← no way exists today. The owner can only stop the run or wait for it. These sessions are headless and never wait for the owner.
- [?] Codex and agy Chat turns also take a message during the turn ← ARCH-13 counts them as tools that do not until a measurement shows otherwise

## shape
- Delegated sessions, shapes found: (1) the message reaches the unit that works now, during its turn; (2) the message reaches the loop and the next unit reads it with its brief; (3) the message names a task and reaches whichever unit takes that task.
- A passed message cannot be withdrawn, and a delegated session still asks the owner nothing.

## views
- -

## prototype
- -

## domains
- [?] ARCH: ARCH-13 (messages during a turn or a run)
- [?] HYPER: HYPER-3 (what a room shows)

## open
- Which session does the owner mean: the Chat turn, the delegated loop sessions, or both?
