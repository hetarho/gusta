---
gusta-kind: ideation
---
# IDEATION lane-reservation
> st:converted@261229 | stage:3 | A session reserves whole lanes, and Progress lists only the tasks that no session holds

## vision
The owner said on 261229: let a session take a lane and reserve its tasks, so that Status keeps only the tasks nobody touches.
Today a session holds one task at a time (`doing` in SESSIONS.md). A loop that was given 15 open tasks shows them all as waiting, the finished ones that have not landed included, so the owner cannot tell which work is free.

## explored
- [o] A session reserves several tasks at once: whole lanes, and single tasks without a lane ← the owner's words
- [o] Progress lists only tasks that no session holds ← the owner's words
- [o] `vibe loop` and a work group reserve their scope when they start. A session that a person drives reserves by a command
- [o] Accepted with the recommendation on 261229: another session cannot start a reserved task and is told who holds it. A choice of the next task passes over reserved ones
- [o] a task added to a reserved lane belongs to the reservation
- [o] the reservation ends with the session, or when it shows no sign of life for the existing stale time. A finished task stays off the list until it lands
- [o] the reservation is kept on the coordination branch, so every device sees it
- [o] A task on files that another session holds waits, not only the reserved task itself ← parallel sessions conflicted in practice; the owner prefers well-drawn borders to many tasks
- [o] Lanes are drawn along files and only the next stage gets tasks ← of 50 recent tasks 40 were connected through shared files
- [x] Deferred to ideation/split-shared-files ← the files change while the Yammy work runs

## shape
- flow: session starts with a scope → reserves its lanes → works through them → ends → what is left is free again
- v1: reservation, refusal, release, Progress / not: a reservation the owner makes by hand on the screen

## views
- [o] a-free-only: only the tasks no session holds, the reservation as a count in the session row → lane-reservation/a-free-only.html
- [x] b-free-and-held: free tasks above, the reserved ones of each session below ← what others hold stays on the screen

## prototype
- -

## domains
- [o] ARCH: what a session holds, ARCH-27, ARCH-43, ARCH-53 and ARCH-54 →ARCH
- [o] WEB: what Progress lists, WEB-54 →WEB

## open
- -
