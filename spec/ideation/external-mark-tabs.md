---
gusta-kind: ideation
---
# IDEATION external-mark-tabs
> st:open@261231 | stage:1 | The owner sees which conversations hold a room's external mark, and is warned only when always allow really is paused

## vision
The warning of an externally commanded room tells the owner to close the marked conversations, but no tab shows which ones they are. It also stands in a room where nothing is always allowed, so nothing is paused.

## explored
- [o] Tell which conversations an external session commanded, on their tabs ← the owner cannot follow the warning's instruction without it
- [o] No warning while the room has no always-allowed kind ← it warned the owner with nothing paused and no external session active
- [x] Change when the mark itself is kept or ends ← the protection of WEB-33 stays as it is; only what is shown changes

## shape
- flow: warning coin → which conversations hold the mark → close them and start a new conversation → the warning ends
- v1: tab mark, warning only with an always-allowed kind / not: a change of the rule that keeps the mark

## views
- -

## prototype
- -

## domains
- [o] WEB: what the room shows of its external mark (WEB-33) and the external sign on a tab (WEB-39)

## open
- Which wireframe stays: a-marked-tabs (a sign and a word on the tab, closed one by one) or b-close-from-warning (the warning names them and closes them with one press)?
- Does the sign on the tabs also go away while the room has no always-allowed kind? The wireframes propose yes.
