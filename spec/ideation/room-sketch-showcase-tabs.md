---
gusta-kind: ideation
---
# IDEATION room-sketch-showcase-tabs
> st:ready@261227 | stage:3 | The room shows sketches and showcases as its own views, and conversations use them without being asked

## vision
The owner said on 261227: Progress only piles up and has lost its meaning. Remove the Progress view and renew Previews. The room's views become Chat, Sketch, Showcase, Live. Sketch and showcase are the core of the product, yet in a conversation they appear only on request and a showcase was almost never seen. Make conversations use them actively and report why this happened: the skills did it well before the chat existed.
Measured on 261227 in this project: 560 finished tasks, 3 sketch choices, 0 showcase choices. The inbox holds 610 lines written in six days (decided 425, suggested 141, parked 44). All 17 parked lines of the form "review finding left after two fixes" name tasks that are finished.

## explored
- [o] Remove the Progress view ← the owner's decision on 261227
- [o] The room's views are Chat, Sketch, Showcase, Live, and the Previews view is split into Sketch and Showcase ← the owner's decision on 261227
- [o] A conversation sketches by itself when a request changes a screen ← the owner's decision on 261227; cause found: a request to build went to the delegated path, where a choice between screens becomes one recommendation and an inbox line
- [o] The entry skill, gusta-sketch and the Chat coordinator's prompt carry the rule ← none of the three named sketch or showcase as something to do unasked, and gusta-sketch let every stage be skipped
- [?] A showcase starts by itself, without the owner's go-ahead

## shape
- flow: request that changes a screen → wireframes hung in Sketch → the owner picks → (behaviour unclear ⇒ variants in Showcase → the owner picks) → SSOT and tasks → implementation
- Stage 3 was skipped: one arrangement was left and the owner chose it.
- v1: the four views, the removal of Progress, a home for what Progress showed, the rules that make a conversation sketch first / not: a redesign of Live, a view across projects

## views
- [o] b-exhibit: one open topic, one wireframe or variant at a time and large, with branch previews, reports and running sessions under Live → room-sketch-showcase-tabs/b-exhibit.html
- [x] a-wall: every topic with its options side by side ← not chosen; options are too small on a phone and the list grows again

## prototype
- -

## domains
- [o] HYPER: the room's four views →HYPER-10
- [o] HYPER: the Progress view removed, with a home for proposals, reports and running sessions →HYPER-54
- [o] HYPER: the Previews view becomes Sketch and Showcase, and branch previews move to Live →HYPER-53
- [o] ARCH: a conversation sketches a screen change first; a showcase is proposed and starts on the go-ahead →ARCH-36

## open
- Does a showcase start by itself? ARCH-36 holds the recommendation until the owner answers: proposed with its cost, started on the go-ahead, because one variant is one session of provider quota.
