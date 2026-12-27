---
gusta-kind: ideation
---
# IDEATION room-sketch-showcase-tabs
> st:open@261227 | stage:1 | The room shows sketches and showcases as its own views, and conversations use them without being asked

## vision
The owner said on 261227: Progress only piles up and has lost its meaning. Remove the Progress view and renew Previews. The room's views become Chat, Sketch, Showcase, Live. Sketch and showcase are the core of the product, yet in a conversation they appear only on request and a showcase was almost never seen. Make conversations use them actively and report why this happened: the skills did it well before the chat existed.
Measured on 261227 in this project: 560 finished tasks, 3 sketch choices, 0 showcase choices. The inbox holds 610 lines written in six days (decided 425, suggested 141, parked 44). All 17 parked lines of the form "review finding left after two fixes" name tasks that are finished.

## explored
- [o] Remove the Progress view ← the owner's decision on 261227
- [o] The room's views are Chat, Sketch, Showcase, Live, and the Previews view is split into Sketch and Showcase ← the owner's decision on 261227
- [o] A conversation offers a sketch or a showcase by itself when a request changes a screen ← the owner's decision on 261227
- [?] Cause 1: a request to build goes to the delegated path, where a choice between screens goes ahead with one recommendation and leaves the alternatives as a decided inbox line (`skills/gusta-start/references/request.md`). The same rule fills the inbox.
- [?] Cause 2: the chat coordinator's prompt (`src/tui-coordinator.mjs`) tells it to carry out direct edits and to wait for a go-ahead before more than one session. A showcase starts several sessions, so it is never the easy path. No sentence there names sketch or showcase as something to offer.
- [?] Cause 3: gusta-sketch lets every stage be skipped, proposes wireframes only when layouts diverge and builds no variant before a choice. In a typed `/gusta sketch` the owner asked for the stages. In a chat the request is one imperative sentence.
- [?] Cause 4: the room has no place that invites a sketch. Previews is a list that is empty until a comparison runs.

## shape
- flow: request that changes a screen → wireframes hung in Sketch → the owner picks → (behaviour unclear ⇒ variants in Showcase → the owner picks) → SSOT and tasks → implementation
- v1: the four views, the removal of Progress, a home for what Progress showed, the rules that make a conversation sketch first / not: a redesign of Live, a view across projects

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-10, the room's four views
- [?] HYPER: HYPER-42 removed, with a home for holding questions, reports and running sessions. HYPER-29 links to a report and HYPER-45 picks lead there today.
- [?] HYPER: HYPER-6, the Previews view becomes Sketch and Showcase, and branch previews get a place
- [?] ARCH: ARCH or skills, when a conversation sketches or showcases without being asked, and what a delegated request does with a choice between screens

## open
- Which view arrangement: b-exhibit or a-wall? Neither is drawn yet.
  - b-exhibit: one open topic, one wireframe or variant at a time and large. Branch previews, reports and running sessions move to Live. Recommended, after the taste principle design/exhibit-focus.
  - a-wall: every topic with its options side by side. Branch previews under Showcase. Reports and running sessions in the menu.
- How far does a conversation go by itself? Wireframes cost one session's turn. A showcase starts one session per variant and uses provider quota, which today needs a go-ahead.
