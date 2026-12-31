---
gusta-kind: ideation
---
# IDEATION progress-one-process
> st:open@261231 | stage:1 | One read of a room's Progress starts one process of the project user, not three

## vision
Asked by the planning agent of a Yammy run, not yet adopted by the owner. One read of Progress calls `invoke` three times, and each call looks up the accounts, passes sudo, starts Node and loads the modules. The screen reads again every 30 seconds while Status is open. Screens and answers stay as they are.
Measured on one made-up project (30 tasks, 3 sessions, 2 Yammy candidates) through the same process as `invoke`, without sudo and the account lookup, medians of 21 alternating reads on a busy machine, before → after: 56 → 48 processes (Node 3 → 1, Git 53 → 47), CPU time 653 → 397 ms, sum of the peak memory of the Node processes 228 → 87 MB (shared pages counted once: 79 → 35 MB). The time of one read gets longer with 8 cores, 244 → 313 ms, and is about the same with 2 cores, 349 → 339 ms.

## explored
- [?] One function reads the three together in one process, and they share one inspection of the checkout ← recommended: built on branch `gusta-chat-abea9bd6`, commit `ff38bac20`
- [?] Share the session context and the coordination record too ← most of the 47 Git calls stay. The core's status and the choices would have to take a context from outside, a larger change than was asked for

## shape
- flow: Progress asks → one `invoke` of `readProject` → the three reads run at the same time → one answer, or a refusal with the reason of the first that fails
- v1: `src/web-progress.mjs`, an optional `inspection` in `src/choices.mjs` and `src/vibe.mjs`, and the tests / not: the answer, the 20 seconds, the 2 seconds, the rules of `vibe status --section progress`
- Not the same as today: the process ends only when all three reads have ended, so a refusal can come later than now. A read that hangs beside a failed one is refused as a timeout.

## views
- -

## prototype
- -

## domains
- [?] WEB: no rule changes, nor in ARCH; a task without a new decision is enough

## open
- Does the owner adopt the branch, with a read that takes about 70 ms longer on a machine with free cores?
