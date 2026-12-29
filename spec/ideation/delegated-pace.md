---
gusta-kind: ideation
---
# IDEATION delegated-pace
> st:open@261229 | stage:0 | Delegated sessions move to the tool with room by the stored usage, as an automatic conversation does

## vision
Quota left unused at a reset is lost. The rule of ARCH-52 moves only the orchestrator of an automatic conversation. Reviews, implementation and scouts keep the order of the `agents` policy until a limit or the switch rule. On 261229 agy stood at 12% used with its reset in 3 days, and codex at 66% with its reset in 6 days. Reviews still went to codex. The owner expected the shipped rule to cover this case too. Target: an owner with several signed-in tools.

## explored
- [o] Extend the pace rule to the sessions a coordinator delegates ← the owner asked for it on 261229, after learning that the shipped rule leaves them out
- [x] A fixed switch rule of 60% for now ← the owner chose to plan the extension alone
- [?] When a tool is left: only when it is short as in ARCH-52 (recommended), or always for the tool with the highest pace
- [?] Whether a tool named by a task `run:` is left too: yes (recommended), or only reviews and scouts move

## shape
- flow: a session is dispatched → pins, limits and the switch rule as today → is the tool it would get short → another allowed tool that is not short and has at least twice its pace → that tool, else the first one stays
- v1: loop units, work workers, reviewers, scouts, and the first session of a comparison / not: chat conversations (ARCH-52 holds), a pin the owner named, later sessions of a comparison, a running session
- recommended, not confirmed: the numbers of ARCH-52 hold (short under 7% a day or 90% of the five-hour window, twice the pace), with no rule for the way back, because every dispatch chooses anew
- recommended, not confirmed: a reviewer takes a tool other than the author's first, and the pace chooses among those
- recommended, not confirmed: a coordinator's preference on a short tool is passed over like one past the switch rule, and the result names the reason
- recommended, not confirmed: the tool moved to runs a model of the same class, and a tool without one is not moved to
- recommended, not confirmed: a model of a group with its own window (agy with models of other makers) is judged by the pace of that window

## views
- -

## prototype
- -

## domains
- [o] ARCH: ARCH-16 (the pace never orders the tools of a delegated session) and the last line of ARCH-52 are replaced, ARCH-15 names the pace among what routes a session

## open
- Which delegated sessions leave a short tool: all of them with a task `run:` included, reviews and scouts alone, or every session always to the tool with the highest pace?
