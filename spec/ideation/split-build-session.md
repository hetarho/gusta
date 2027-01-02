---
gusta-kind: ideation
---
# IDEATION split-build-session
> st:open@270102 | stage:0 | The coordinator of an omakase proposal plans in one session and builds in a new one

## vision
An omakase proposal (the look, or one feature) is one conversation in one native session from the first talk to the landing. Its context grows to about 360k tokens, mostly the pictures and comparisons of the planning, and every later call of the building reads all of it again. The owner wants the same result for fewer tokens, above all of the Claude account.

Measured 270102 on two running omakase projects, six hours of records, from the native session logs:
- The coordinator's rooms read 84M of 226M input tokens (37%).
- About half or more of a room's input is read after the orchestrator has adopted the proposal. The context then stands at 230k to 310k.
- When the tasks are written, 8 to 20 calls of a feature are still to come, each reading about 280k of planning that the spec already holds.

## explored
- [?] Cut after the decisions and tasks are written and published, before the building starts ← all that the building needs stands in the spec by then; estimated 15 to 33% less input of a feature's room
- [?] Cut at the adoption, before the documents are written ← estimated 24 to 37% less, but what was agreed only in the talk can be missing from the decisions
- [?] No cut, compact the session earlier ← a summary is written by a model and may drop what was agreed

## shape
- flow: talk, comparison, adoption → decisions and tasks published → new native session in the same conversation(reads the spec and the task list) → building, review, landing → answer with the landed commit
- v1: omakase proposals / not: conversations with the owner, other Yammy runs

## views
- -

## prototype
- -

## domains
- [?] ARCH: where the native session of an omakase proposal is cut, what the new one is given, what happens when the tasks are not published

## open
- Where is the cut: after the tasks are published (recommended) or at the adoption?
