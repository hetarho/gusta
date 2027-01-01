---
gusta-kind: ideation
---
# IDEATION omakase-waiting-row
> st:open@270101 | stage:2 | The project list shows at a glance that an omakase proposal waits for the owner

## vision
The row of an omakase project looks the same while agents work and while its proposal waits for the owner. Only the small status text differs. The unread dot makes it worse: it lights for answers of the agents that the owner does not need to read.

## explored
- [o] A waiting proposal is marked by design in the project list ← the owner asked for it
- [o] The dot does not light for what the owner need not read ← it confused the owner
- [o] The same mark for the request at the end of the work, which also waits for the owner
- [o] The dot lights only for a result of a conversation that the owner wrote in. The agents' own conversations of the work light none

## shape
- flow: proposal waits → marked row in the list → press → the proposal in the Chat view
- v1: the row of an omakase project, the rule of its dot / not: the rows of ordinary projects

## views
- [o] a-lit-row: same row size, bright edge, a question mark and a pill → omakase-waiting-row/a-lit-row.html
- [x] b-proposal-card: the row grows into a card with the proposal's name and purpose ← the owner chose a-lit-row

## prototype
- -

## domains
- [o] WEB: WEB-68 — the mark of a waiting row and the rule of the unread dot

## open
- -
