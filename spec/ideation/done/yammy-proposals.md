---
gusta-kind: ideation
---
# IDEATION yammy-proposals
> st:converted@261229 | stage:3 | A planning agent holds an ordinary conversation in the owner's place, up to a showcase, and then asks the owner to look

## vision
The owner said on 261229: until now every plan starts with the owner. An agent should propose plans at an interval, like a pull request: a tab opens by itself in another colour and asks what the owner thinks. All of it carries one name, Yammy. The Yammy settings hold the interval. The Start Yammy button becomes "Yammy now" and runs at once, outside the interval.
The owner corrected the first drafts on 261229: the planning agent goes through the same process as the owner does today. It opens a conversation, plans in it, looks at the sketches and the showcase, and asks the owner once it finds the result complete. The only interface added is the proposal to the owner. The screen is not shown inside the chat: a real showcase is served, and the chat says that it was made and asks to check it. The whole talk between the agents is kept.

## explored
- [o] One name and one feature, Yammy, for the run at an interval and the run at once ← the owner's decision on 261229
- [o] The planning agent takes the owner's seat in an ordinary conversation of the room; the coordinator answers it as it answers the owner ← the owner's decision on 261229
- [o] Sketches and showcases of that conversation stand in the room's existing Sketch and Showcase views ← the owner's decision on 261229
- [o] The planning agent decides when the result is complete, and then the owner is asked ← the owner's decision on 261229
- [o] The whole talk between the agents is kept and can be read as any conversation ← the owner's decision on 261229
- [o] The proposal's tab has another colour and becomes an ordinary one when the owner first writes ← the owner's decision on 261229
- [o] On or off, and the interval in hours or days, are settings ← the owner's decision on 261229
- [x] An automatic run stops at the sketch and builds a showcase only on request ← the owner chose to go up to the showcase on 261229
- [x] A separate feature named auto-plan next to Yammy ← the owner merged the two on 261229
- [x] A proposal screen of its own, with the built screen inside the chat or in place of it ← the owner on 261229: the existing views already show it
- [o] The tab opens as soon as the agents begin to talk and keeps its colour until the owner first writes ← the owner's decision on 261229

## shape
- flow: interval or Yammy now → new conversation → planning agent writes in the owner's place ↔ coordinator → sketch → the planning agent picks → showcase → the planning agent looks and asks for changes → complete → request to the owner in the same conversation → owner(pick in Showcase | write | leave)
- Recommendation shown to the owner, no objection: the messages of the planning agent are marked as an agent's. They are never the owner's approval, choice or taste.
- Recommendation shown to the owner, no objection: nothing lands before the owner picks. The planning agent cannot approve paid, irreversible or security matters.
- Recommendation shown to the owner, no objection: off by default; turning the interval on is the owner's go-ahead for the quota of its runs, each held by `yammy-hours`; an interval run rests while a proposal waits; a run may end without a proposal; Yammy now runs even while a proposal waits.
- Recommendation shown to the owner, no objection: the owner may write while the agents talk. The planning agent then leaves and the owner goes on.
- v1: the interval on the always-on server, Yammy now, the planning agent's conversation, the request to the owner, the settings / not: an interval without the server, proposals across projects

## views
- [x] a-talk: the proposal tab opens on a talk with the built screen inside the chat ← the showcase belongs in the Showcase view
- [x] b-screen: the proposal tab opens on the built screen ← no new screen is wanted; the existing views show it

## prototype
- -

## domains
- [o] ARCH: a Yammy run is a conversation between a planning agent and the coordinator up to a showcase; the interval, its limits and when it rests →ARCH-50 →ARCH-43 →ARCH
- [o] ARCH: the planning agent's go-ahead for a showcase, and what its messages can never approve or teach →ARCH-51 →ARCH-36 →ARCH-38 →ARCH-12 →ARCH
- [o] WEB: the marked tab, the request to the owner and the mark on an agent's message →WEB-64 →WEB-53 →WEB
- [o] WEB: Yammy now in place of the Yammy button, and the interval in project settings →WEB-28 →WEB-44 →WEB

## open
- -
