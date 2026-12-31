---
gusta-kind: ideation
---
# IDEATION journal-start-read
> st:converted@261231 | stage:1 | The server reads and parses its event log once while it starts, not once for each service

## vision
Proposed in a Yammy run and adopted by the owner on 261231. While the server starts, five calls of its services read the whole log and parse it again, one after the other and all synchronous. A restart, an update and a return to an earlier version wait for it. Screens and behavior stay as they are.
Measured with every service of a real server on made-up logs of 20,000 events in a temporary folder (median of 7 starts, before → after): with long progress frames (94 MB) 25 → 5 file reads, 516 → 117 MB, 105,005 → 20,003 parsed lines, 2,243 → 942 ms until it accepts requests. With short frames (4 MB) 26 → 6 MB and 523 → 341 ms. With an empty log a start takes about 250 ms.

## explored
- [o] The journal holds the parsed events of each file while the server starts and gives every reader a copy that shares only the strings ← adopted by the owner: no service changes, and a reader can change its events as today
- [x] Give every reader the same frozen events ← a service that changes one of them later would throw
- [x] One pass over the log that feeds every service ← each service would have to be split, and what an earlier service appends during the start would need a second way to reach the later ones

## shape
- flow: hold → the services are created one by one and read the log → let go before the server listens, also when the start fails
- An appended event joins the held file as it was stored. A new file and a deleted one are followed.
- v1: `src/web-journal.mjs`, `src/web-server.mjs`, `src/web-contract.mjs` and their tests / not: the services, the stored form, the cut of a torn end, rotation and deletion, the read of the newest file as the log is opened
- Right after the start up to about 100 MB more memory is in use with long frames, until the next garbage collection. Nothing refers to it any more.
- T931 changes the same loop in `since`. While the log is held the whole file is read, and its partial read applies otherwise.

## views
- -

## prototype
- -

## domains
- [o] ARCH: the server's event log keeps its stored form and its answers, so no decision changes and T934 carries the work →ARCH

## open
- -
