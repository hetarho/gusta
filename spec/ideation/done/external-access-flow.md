---
gusta-kind: ideation
---
# IDEATION external-access-flow
> st:converted@261229 | stage:2 | External access in Settings works like an ordinary product: one button, a sheet that asks the scope and then shows the code, and active sessions as tidy cards

## vision
The Connection tab of Settings shows every choice of external access at once (scope, lobby reading, idle time), and a code or a request appears as a block that was not there before. The active sessions are a tall list of plain text lines. The first card, Pair another device with its button Get a code, does not say what the code is for.

Owner's request (261229): find out what Get a code at the top of Connection is; make external access flow as in ordinary products, with a modal or bottom sheet: press External access, choose the projects, press, and the code shows; tidy the active external sessions into cards.

## explored
- [o] Get a code is the pairing of the owner's own device on the private network (WEB-5). It is another thing than an external code (WEB-31), and its label must say so. ← the owner could not tell what it was
- [o] Issuing runs in one sheet: scope with lobby reading and idle time → code → the request to approve. Nothing of it lies on the tab. ← owner's request
- [o] An active session is one compact card: device, scope, start and idle time, End. ← owner's request

## shape
- flow: Connection tab → sheet: scope → code → approve or refuse → session card
- v1: the Connection tab's device pairing and external access / not: rules of codes, sessions and rights, which stay as WEB-30, WEB-31, WEB-32 and WEB-52 say

## views
- [o] a-own-buttons: external access and adding a device each have a button of their own; the external one opens the scope at once → external-access-flow/a-own-buttons.html
- [x] b-one-button: one Connect a device button that asks first which kind of device it is ← owner chose a-own-buttons; this one adds a step to every issue

## prototype
- -

## domains
- [o] WEB: how the external access section issues, approves and lists sessions →WEB

## open
- -
