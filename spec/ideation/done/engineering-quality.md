---
gusta-kind: ideation
---
# IDEATION engineering-quality
> st:converted@261231 | stage:3 | Test how well agents understand a change, decide who should examine it and leave the product ready for the next change

## vision
The person talking to GUSTA needs a quick and competent interlocutor. A possible refactor is enough reason to ask a strong engineer to investigate. The coordinator weighs the returned evidence and explains its own recommendation. The owner should be able to tell whether any of this helps over giving a strong model the request alone.

## explored
- [o] Compare a high-effort Astra session with current GUSTA on the same request and starting tree. Vary the coordinator separately from the expert, implementation model and checks.
- [o] Score early useful communication, missed signals, unnecessary referrals and the final judgement separately. Allow a review that rules out a refactor.
- [o] Vary one owner constraint or one fact about the current project at a time. Follow the initial change with a new request in a fresh session and include products that stay small.
- [o] Test context, checks selected by risk and reuse aids as separate interventions. Count regressions, drift, unnecessary complexity, time, usage and owner effort.
- [x] Mandate a particular architecture, framework, database, optimization or model for all products ← context determines whether it helps.
- [x] Have the person-facing coordinator do a full audit on each message ← it delays a useful reply even for routine work.

## shape
- flow: fix the case and grading rules → observe the first decision → obtain expert evidence when warranted → decide → implement → change again → compare outcomes and limits
- v1: a reproducible engineering evaluation and a bounded first comparison. Use a small set of paired cases and independent checks. Leave production routing, skill changes and adoption to a later decision based on results.
- Later comparisons cover changes to data integrity and query growth, UI update cost and recovery from reordered or failed writes, cross-branch duplicates, naming plus search versus a refreshed symbol index, and the impact of stale decisions. Recheck useful aids as models change.

## views
- -

## prototype
- -

## domains
- [o] EVAL: engineering evaluation, coordinator judgement, evidence from later changes and criteria for proposing workflow changes →EVAL

## open
- -
