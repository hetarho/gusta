---
gusta-kind: ideation
---
# IDEATION external-reconnect
> st:converted@261226 | stage:3 | A device that had an external session reconnects with one press and the owner's approval, without a new code

## vision
The owner asked on 261226: in external access, a session that was connected once should come back when the owner presses reconnect, gets an alert and confirms it. Today an ended external session never comes back (HYPER-31): the owner goes to a trusted device, issues a new external code, types it on the external page and approves. After every idle end the owner repeats all of it on a device they already approved.

## explored
- [o] The ended session stays ended. A press on Reconnect and the owner's approval start a new session, which the owner sees as a reconnection: no code is typed, and the scope, lobby reading and idle time are those of the earlier session ← the owner said on 261226 that the session itself need not be revived, it only has to look reconnected to the owner
- [o] Reconnect is offered only after an idle end. Log-out, an end from a trusted device, a disconnected host name and a server restart remove it ← the owner confirmed the proposed values on 261226: those ends are the owner closing the door on purpose, and a restart empties the server's memory
- [o] The right to ask for a reconnect lasts 24 hours after the session ended ← the owner confirmed it on 261226
- [o] The external device keeps a reconnect mark besides the session's cookie, and reconnect requests are limited ← the owner confirmed it on 261226; the limits (a refusal or 3 unanswered requests end the right, one waiting request for a device) were set by the assistant
- [o] The approval reaches a trusted device as a system notification as well ← proposed with the first draft and not objected to; the owner is away from the trusted device's screen when they press Reconnect
- [x] Reconnect after log-out, and a period other than 24 hours ← offered as choices on 261226, the owner took the proposed values

## shape
- flow: external session(idle end) → external page(Reconnect) → trusted device(notification → confirmation number, label, scope, idle time) → owner(approve | refuse | no answer in 2 minutes) → new session(same scope)
- v1: reconnect of a device that had an approved session / not: a session that renews itself, a change of scope at reconnect, reconnect without a trusted device's approval
- Stages 2 and 3 were skipped: the page gains one button and the section one list, with no layout to compare.

## views
- -

## prototype
- -

## domains
- [o] HYPER: reconnect by approval, its period, what ends the right, the list on a trusted device and the notification →HYPER
- [o] ARCH: the reconnect mark as a second cookie, kept as a hash in memory, and its route without a session →ARCH

## open
- -
