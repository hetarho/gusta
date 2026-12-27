---
gusta-kind: ideation
---
# IDEATION resume-after-restart
> st:open@261227 | stage:0 | An answer that a server restart cut goes on by itself after the restart

## vision
After an update the owner walks through every room and tells each conversation to go on. Project work survives a restart →~HYPER-9, but the answer of each conversation is cut and waits for the owner's next message.
The owner: "Even after an update, lose as little of the work in progress as possible, restart every session that was running by itself, keep the user's recent prompt and run it again."
Core value: an update costs the owner no round through the rooms.

## explored
- [o] The server keeps the last message of the owner for each answer that works, and after a restart every answer the restart cut starts again by itself ← the owner's request
- [?] The cut answer goes on in the same session, told that a restart cut it and which message it was answering, over sending the message again as a new one (recommended, not confirmed) ← work already done is not done twice
- [?] Every restart counts: an update, a move now, a reboot and a crash. An answer the owner stopped by hand is not started again (recommended, not confirmed)
- [?] An answer starts again once. One that a restart cuts again is shown as cut and waits for the owner (recommended, not confirmed) ← an answer that brings the server down must not loop
- [?] A rights request whose outcome is unknown is still not given again →~HYPER-18; the answer that goes on is told so (recommended, not confirmed)
- [?] A move still waits for open answers, and move now cuts them and they go on after it (recommended, not confirmed)

## shape
- flow: restart → open answers cut → next start → start check over → each cut answer goes on in its session(lobby and rooms) → the conversation says that it went on after a restart
- v1: the conversations of the lobby and of every room, one restart per answer / not: restarting project work (it continues), answers the owner stopped

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-9 (a cut answer waits for the owner's next message) and HYPER-20 (move now cuts the open answers)

## open
- Go on in the same session, or send the message again as new
- Which restarts count, and whether the move still waits for open answers
