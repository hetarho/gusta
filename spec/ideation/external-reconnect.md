---
gusta-kind: ideation
---
# IDEATION external-reconnect
> st:open@261226 | stage:0 | A device that had an external session reconnects with one press and the owner's approval, without a new code

## vision
The owner asked on 261226: in external access, a session that was connected once should come back when the owner presses reconnect, gets an alert and confirms it. Today an ended external session never comes back (HYPER-31): the owner goes to a trusted device, issues a new external code, types it on the external page and approves. After every idle end the owner repeats all of it on a device they already approved.

## explored
- [?] Reconnect by approval alone: the external page of a device that had a session offers Reconnect, the trusted devices show the approval with the confirmation number, and the owner's yes starts a new session with the scope, lobby reading and idle time of the earlier one ← the owner's request on 261226; proposed by the assistant, not yet confirmed
- [?] Reconnect is offered only after an idle end. Log-out, an end from a trusted device, a disconnected host name and a server restart remove it ← proposed: those ends are the owner closing the door on purpose, and a restart empties the server's memory (HYPER constraint: codes and sessions in memory only)
- [?] The right to ask for a reconnect lasts 24 hours after the session ended ← proposed: long enough for a day of work away, short enough that a forgotten device stops asking
- [?] The approval reaches a trusted device as a system notification as well ← proposed: HYPER-34 sends none for an external approval today, and the owner is away from the trusted device's screen when they press Reconnect

## shape
- flow: external session(idle end) → external page(Reconnect) → trusted device(notification → confirmation number, label, scope, idle time) → owner(approve | refuse | no answer in 2 minutes) → new session(same scope)
- v1: reconnect of a device that had an approved session / not: a session that renews itself, a change of scope at reconnect, reconnect without a trusted device's approval
- The security questions below are the owner's to decide; none is taken as decided.

## views
- -

## prototype
- -

## domains
- [?] HYPER-31: an ended session comes back by approval alone; the external page keeps a reconnect mark besides the session's cookie
- [?] HYPER-34: a notification for an external approval that waits
- [?] ARCH-22: what the external listener keeps and answers for a reconnect request

## open
- Does the proposed reconnect (idle end only, 24 hours, same scope, approval with the confirmation number) match what the owner wants?
- May the external device keep a reconnect mark, when today it keeps nothing but the session's cookie?
- How are reconnect requests limited so that a device with the mark cannot flood the owner with approvals?
