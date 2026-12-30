---
gusta-kind: ideation
---
# IDEATION exhibit-topic-switch
> st:open@261230 | stage:1 | Where several topics wait in Sketch or Showcase, the owner sees which ones and goes straight to one

## vision
Request of the planning agent of a Yammy run (261230), not of the owner. Where several topics wait, one line names how many and leads only to the next one. The owner cannot see which topics wait, since when, or which one is shown. Coming back to a topic starts at its first option again.
Checked in the code on 261230: the claims hold. The answer of the server already carries the day, the options and the provisional pick of each waiting topic. The line goes round, so the earlier topic is reached only by passing all the others.

## explored
- [o] One option stays large, one at a time, and no wall of options ← the owner did not choose the wall in room-sketch-showcase-tabs
- [o] The list of topics is calm, and the staging stays with the picture ← request, and the confirmed taste design/stage-moments-calm-lists
- [o] One waiting topic looks exactly as today ← request
- [o] No new server API, no stored state, no search and no sort setting ← request
- [?] How the owner chooses a topic: a sheet from the title, a strip above the picture, or a list below it
- [?] The planning agent picked a-title-sheet provisionally on 261230. b-strip and c-list-below stay open for the owner
- [?] The shown topic and the shown option of each topic are remembered by name while the room stays open, apart for Sketch and Showcase, so a visit to Chat keeps them. A newer topic changes the count and not the picture. An option that is gone gives way to the first one
- [?] A link to a settled topic keeps its notice, and its button opens the sheet, or goes straight to the one topic that waits
- [x] A page with the list of topics before the picture ← one more level before anything can be judged, which the owner turned down for Settings

## shape
- flow: several wait → the owner sees name, day, number of options and provisional pick of each → presses one → its picture hangs, at the option seen last
- v1: the choice of a topic, its place among the waiting ones, the option seen last / not: server, stored state, search, sorting, a wall of options, the state inside a framed option

## views
- -

## prototype
- -

## domains
- [?] WEB: how a view names several waiting topics and goes between them, and the option seen last →~WEB-53

## open
- Which of a-title-sheet (recommended), b-strip and c-list-below stays?
- A prototype of a-title-sheet alone, in the client's own code with sample data, waits for the owner on the branch gusta-chat-f844adcd. Its files under web/src/mock and the VITE_MOCK switch are samples and no part of the change.
- A topic opened by a link counts as shown last, so the view keeps it after a visit to Chat. Until now the view went back to the newest one. Is that right?
- WEB-53 says that one line names how many wait and switches between them, and that a view shows the newest topic. Both sentences change when the owner adopts this.
- The day of a sketch is the day its planning document was opened, not the day its wireframes were hung, and a day has no hour. Recommended: show the day without the word hung.
