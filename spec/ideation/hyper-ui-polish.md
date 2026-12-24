---
gusta-kind: ideation
---
# IDEATION hyper-ui-polish
> st:open@261224 | stage:0 | The Hyper web client feels finished: a plan bar in the theme, a Yammy button that is found, notices paged from the top, answers to a press at once, and times in hours, minutes and seconds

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
- [?] Where exactly the Yammy button stands and how the notice panel looks
- [?] What marks a notice as read, and whether the mark is kept per device or on the server
- [?] Whether rights approval, account, domain, external access and upgrade also show their result before the server confirms

## shape
- flow: lobby line → panel from the top(not read | all) → one notice(swipe | previous | next | link) → read
- flow: press → shown at once → server(taken ⇒ settled | refused or lost ⇒ taken back with the reason)
- v1: the five requests, with reduced motion followed / not: a new comparison or notification feature, a light theme

## domains
- [o] HYPER: HYPER-28 button place, HYPER-29 notice panel, HYPER-13 optimistic state and its failure, HYPER-3 plan bar and durations

## open
- Which form and how many wireframes for the Yammy button and the notice panel?
- What marks a notice as read?
- Is the read mark kept per device or on the server?
- Which actions wait for the server before they show a result?
