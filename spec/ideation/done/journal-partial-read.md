---
gusta-kind: ideation
---
# IDEATION journal-partial-read
> st:converted@261231 | stage:1 | The server reads and parses only the part of its event log that a call asks for

## vision
Proposed in a Yammy run and adopted by the owner on 261231. `since(id, streams)` reads whole files and parses every line, even for one event. The work is synchronous, so the server's other requests and live streams wait. Screens and behavior stay as they are.
Baseline on a fixed log of 20,000 events in a temporary folder (median of 21 runs): with long progress frames (94 MB) the last 10 events take 63 ms and parse 5,000 lines, the `system` stream takes 221 ms and parses 20,000 lines. With short frames only (4 MB) the same calls take 6 ms and 25 ms.

## explored
- [o] Read the tail of the first file needed, growing the piece until it reaches the asked id, and check the id and stream at the start of a line before parsing it ← adopted by the owner: no state to keep, reads 0.3 MB instead of 23 MB for the last 10 events (0.3 ms)
- [x] Read whole files and only skip the parsing ← simpler by one function, but the last 10 events still take 18 ms with long frames
- [x] Keep the place of each line in memory ← has to follow append, rotation, a cut end and a reopen; the tail read is already under 1 ms

## shape
- flow: pick the files by name → read the tail of the file that holds the id, whole files after it → check the start of each line → parse only the wanted lines
- The start of a line is `id`, `at`, `stream` in this order, as every version of `append` has written it. The check is anchored there, so text inside `data` cannot match. A line with another start is parsed in full.
- v1: `src/web-journal.mjs` and its test / not: the callers, the stored form, a cache of events, the reading of the newest file at start

## views
- -

## prototype
- -

## domains
- [o] ARCH: the server's event log keeps its contract, so no decision changes and T931 carries the work →ARCH

## open
- -
