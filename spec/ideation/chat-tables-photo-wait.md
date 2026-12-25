---
gusta-kind: ideation
---
# IDEATION chat-tables-photo-wait
> st:open@261225 | stage:0 | Answers read well on a phone, tables included, and a message with photos can be sent while a turn works

## vision
The owner reads answers on a phone. A table in an answer is shown as its written text with pipes, so it does not read as a table. A message with photos sent while a turn works is refused ("Photos cannot wait"), so the owner must watch for the end of the turn before sending a screenshot. The owner also saw a room whose third view read Report after it had read Progress, with older history after each reload.

## explored
- [o] An answer's table is drawn as a table ← the owner: "it does not even look like a table"
- [o] A message with photos sent while a turn works is taken and waits, and reaches the coordinator with its photos when the turn ends ← the owner: "let photos be put in the queue too; while you work the chat does not go"
- [o] The Report tab seen in place of Progress is treated as a defect: the client in force names the view Progress (HYPER-42) and the server serves that client. A scout found that the screen matches a client of 0.25.9 or older, that no check reloads a client whose build differs from the server's, and that index.html is served without validators, so a restored tab or installed app can reuse it with its old assets. How the old client came back is not proven.
- [?] A client whose build differs from the server's reloads itself once per server version, and index.html is never stored by the browser ← the scout's proposal, not yet chosen by the owner
- [?] A version move also waits while a room conversation answers; today only the lobby is asked ← found by the scout, not asked for by the owner
- [?] How a table wider than the phone is shown: a table scrolled sideways inside its own frame, or each row as a card with the column names as labels

## shape
- flow: owner(sends text + photos while a turn works) → shown at once as waiting, withdrawable(photos return to the input box) → turn ends ⇒ delivered in the order sent with its photos
- flow: answer(text with a table) → header row and body rows drawn as a table → wider than the screen ⇒ (undecided)
- v1: tables in answers, photos in waiting messages, the stale client defect / not: passing photos into a working turn, other markup (images, nested lists, HTML)

## views
- -

## prototype
- -

## domains
- [o] ARCH-11: tables join the rendered markup; cells take the same inline markup as a paragraph; model output is still never HTML
- [o] ARCH-13: a message with photos waits like a message that cannot be passed; a command still does not wait
- [o] HYPER-11 HYPER-35: the waiting message shows its photos; withdrawing or a refusal returns them to the input box
- [?] HYPER-9: a client older than the server reloads itself; index.html is not stored
- [?] HYPER-20: a version move waits for room answers as for the lobby's

## open
- How is a table wider than the phone shown: sideways scroll or one card per row?
- Adopt the stale client fix (reload on a build mismatch, index.html not stored)?
- Should a version move wait for a room's open answer too?
- Reading aloud skips tables today (HYPER-12 area): keep?
