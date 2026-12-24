---
gusta-kind: ideation
---
# IDEATION hyper-ui-polish
> st:converted@261224 | stage:3 | The Hyper web client feels finished: a plan bar in the theme, a Yammy button that is found, notices paged from the top, answers to a press at once, and times in hours, minutes and seconds

## vision
The owner works from a phone. Parts of the client still look unstyled, hide a main action or show nothing until the server answers, so it seems to hang. The owner's five requests of 261224:
1. The plan's progress bar looks crude. Match it to the design's tone.
2. The Yammy button sits at the top and is hard to notice. Make it easy to see.
3. The lobby's room notices need a proper animation. The bottom sheet appears abruptly. The button is at the top, so the panel should come down from the top. Page through notices rather than list them all. A read notice goes away and is marked read. Two tabs are possible: not yet read, and everything from the past.
4. Nothing is updated optimistically, so a slow server looks like a lag. Update optimistically.
5. The time under "Writing the answer" shows seconds only. Show hours, minutes and seconds.

## explored
- [o] Plan bar: a thin rounded track in the theme's edge tone with a gold fill, and the count beside the title ← the browser's own `<progress>` is drawn unstyled today
- [o] Yammy button leaves the header and stands near the input box ← the owner finds the top hard to notice; changes HYPER-28
- [o] Notices open in a panel that comes down from the top, one notice at a time, moved by swiping or by previous and next controls ← the line that opens it is at the top; changes HYPER-29
- [o] Two tabs in the panel: not read, and all ← the owner's suggestion
- [o] While every notice is read, the lobby's line stays without a count ← past notices must stay reachable
- [o] A press shows its result at once, and a failure takes it back, returns the text to the input box and gives the reason ← the server answers a message only after the room's engine has opened and taken it
- [o] Durations read as "1시간 2분 5초" and "1h 2m 5s", without leading zero units, for the working line and for the plan's verification times
- [o] The wireframes still look a little crude to the owner: the built screens get refined spacing, depth and movement ← said when choosing
- [o] A notice becomes read when the owner moves past it, opens one of its links or closes the panel while it is shown; a notice not yet shown stays unread ← the owner chose this over a read button and over opening the panel
- [o] Sending, answering an option, Stop, taking a waiting message back, a new conversation and starting Yammy show their result at once. Rights approval, accounts, the domain, external access and the upgrade show at once that they are in progress and show the result only after the server confirms ← the owner chose this; a security answer must not look given and then be taken back
- [o] The read mark is kept per device, as the gold dot of the room list is ← no server change; the owner took the recommendation
- [o] The movement is documented and built without comparing code variants, and refined on the running screen ← the owner took the recommendation

## shape
- flow: lobby line → panel from the top(not read | all) → one notice(swipe | previous | next | link) → read
- flow: press → shown at once → server(taken ⇒ settled | refused or lost ⇒ taken back with the reason)
- v1: the five requests, with reduced motion followed / not: a new comparison or notification feature, a light theme

## views
- [o] yammy-line: a gold filled "Yammy" button with one line of explanation directly above the input box → hyper-ui-polish/yammy-line.html
- [x] yammy-tool: a gold outlined button in the tool row ← the owner chose the more visible place
- [x] yammy-band: a start band in the run band's place ← the owner chose the lower button line
- [o] notice-stack: not read as a stack of cards moved away one by one, all as a list by day → hyper-ui-polish/notice-stack.html
- [x] notice-one: one card with its neighbours at the sides in both tabs ← the owner chose the stack and the dated list
- [x] notice-rooms: a room is chosen and its notices are paged in large type ← the owner chose the stack and the dated list
- [o] common: plan bar, durations, a message shown at once and its failure, and the lobby line in both states → hyper-ui-polish/common.html

## prototype
- -

## domains
- [o] HYPER: button place (HYPER-28), notice panel (HYPER-29), effects shown at once and their failure (HYPER-35), plan bar and durations (HYPER-36), one finish for surfaces and movement (HYPER-37) →HYPER

## open
- -
