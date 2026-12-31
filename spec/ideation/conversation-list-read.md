---
gusta-kind: ideation
---
# IDEATION conversation-list-read
> st:open@261231 | stage:1 | Listing conversations does not read the body of the held conversation again while its file is unchanged

## vision
Asked by the planning agent of a Yammy run, not yet adopted by the owner. `list()` answers from the index, but reads, parses and checks the whole file of the conversation its handle holds on every call. The server keeps one handle per folder, on the newest conversation, and parsing holds up its other requests and streams. Screens and behavior stay as they are.
Measured on made-up conversations in a temporary folder with one command (medians of 41 and 21 calls, two or more runs, before → after): `list()` with a held file of 4 MB 13 to 15 ms → 1.1 to 2.7 ms and 3,973 KB → 8 KB read; `lastChat` of 10 such projects at once 81 to 90 ms → 5 to 6 ms, longest block 41 to 45 ms → 0.4 ms. Short conversations: no difference beyond the noise.

## explored
- [?] Remember the size and time of the file the held turns were read from, and read it again in `list()` only when they differ ← recommended: the turns kept for a store that cannot be read stay as new as today. Built on branch `gusta-chat-4709ae12`
- [?] Never read the body in `list()` ← saves one read after each change, but turns another handle saved would be missing from `snapshot()`, `read()` and `context()` once the file is damaged

## shape
- flow: read the index → check the size, time and rights of the held file → read it only when changed → answer from the index, or from what was read last when a step fails
- v1: `src/conversations.mjs` and its test / not: `src/web-journal.mjs`, a new cache, the stored form, the full read when a conversation is opened
- Not the same as today: a held file damaged with its size and time both unchanged is not noticed by `list()`, as the index already does not notice it for other conversations. `snapshot()`, `read()` and `context()` still notice it.

## views
- -

## prototype
- -

## domains
- [?] ARCH: no rule changes; a task without a new decision is enough

## open
- Does the owner adopt the branch?
