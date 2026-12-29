---
gusta-kind: ideation
---
# IDEATION yammy-proposals
> st:open@261229 | stage:1 | Yammy plans, builds a working MVP and proposes it in a tab of its own, at an interval or at once

## vision
The owner said on 261229: until now every plan starts with the owner. An agent should propose plans at an interval, like a pull request: a tab opens by itself in another colour and says "I tried this, what do you think?". What the owner and an agent do together (chat, sketch, showcase) is done by two agents. All of it carries one name, Yammy. The Yammy settings hold the interval. The Start Yammy button becomes "Yammy now" and runs at once, outside the interval.

## explored
- [o] One name and one feature, Yammy, for the run at an interval and the run at once ← the owner's decision on 261229
- [o] A run goes through chat, sketch and showcase between two agents and ends with a working MVP ← the owner's decision on 261229; a proposal is judged by using it
- [o] The proposal opens a tab by itself in another colour, and the tab becomes an ordinary one when the owner first writes ← the owner's decision on 261229
- [o] On or off, and the interval in hours or days, are settings ← the owner's decision on 261229
- [x] An automatic run stops at the sketch and builds a showcase only on request ← the owner chose the working MVP on 261229
- [x] A separate feature named auto-plan next to Yammy ← the owner merged the two on 261229
- [?] What the proposal tab shows first: the talk or the working screen

## shape
- flow: interval or Yammy now → planner agent finds one worthwhile want → maker agent sketches → planner picks → maker builds one MVP → independent review → proposal tab → owner(adopt | talk | later | refuse)
- Recommended, not yet confirmed: off by default; one proposal per run; an interval run rests while a proposal waits, while nothing changed or when usage is short; a run may end without a proposal; Yammy now runs even while a proposal waits.
- Recommended, not yet confirmed: turning the interval on is the owner's standing go-ahead for the quota of its runs, each held by the time limit of `yammy-hours`.
- Recommended, not yet confirmed: the pick of the planner agent is never recorded as a choice or a taste of the owner. Nothing lands before the owner adopts. Adopting leads to spec, tasks and implementation with the MVP as reference.
- Recommended, not yet confirmed: the scope setting stays. Its default becomes product. An improvement without a screen is proposed in the same tab with its measurement before and after.
- v1: the interval on the always-on server, Yammy now, the proposal tab, the settings / not: an interval without the server, proposals across projects

## views
- -

## prototype
- -

## domains
- [?] ARCH: a Yammy run is planning by two agents up to a working MVP; the interval, its limits and when it rests
- [?] ARCH: the exception for Yammy to the rule that a showcase never starts by itself (ARCH-36), and the settings sheet (ARCH-9)
- [?] WEB: the proposal tab (WEB-39), and Yammy now in place of the Yammy button (WEB-28)

## open
- Does the proposal tab open on the talk with the screen in it, or on the working screen with the reason folded?
