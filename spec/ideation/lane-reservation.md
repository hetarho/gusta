---
gusta-kind: ideation
---
# IDEATION lane-reservation
> st:open@261229 | stage:1 | A session reserves whole lanes, and Progress lists only the tasks that no session holds

## vision
The owner said on 261229: let a session take a lane and reserve its tasks, so that Status keeps only the tasks nobody touches.
Today a session holds one task at a time (`doing` in SESSIONS.md). A loop that was given 15 open tasks shows them all as waiting, the finished ones that have not landed included, so the owner cannot tell which work is free.

## explored
- [o] A session reserves several tasks at once: whole lanes, and single tasks without a lane ← the owner's words
- [o] Progress lists only tasks that no session holds ← the owner's words
- [?] Proposed: `vibe loop` and a work group reserve their scope when they start. A session that a person drives reserves by a command
- [?] Proposed: another session cannot start a reserved task and is told who holds it. A choice of the next task passes over reserved ones
- [?] Proposed: a task added to a reserved lane belongs to the reservation
- [?] Proposed: the reservation ends with the session, or when it shows no sign of life for the existing stale time. A finished task stays off the list until it lands
- [?] Proposed: the reservation is kept on the coordination branch, so every device sees it

## shape
- flow: session starts with a scope → reserves its lanes → works through them → ends → what is left is free again
- v1: reservation, refusal, release, Progress / not: a reservation the owner makes by hand on the screen

## views
- -

## prototype
- -

## domains
- [o] ARCH: what a session holds, ARCH-27 and ARCH-43 →ARCH
- [o] WEB: what Progress lists, WEB-54 →WEB

## open
- Which view: free tasks alone with a count on the session (a-free-only), or free tasks above and each session's reserved tasks below (b-free-and-held)?
