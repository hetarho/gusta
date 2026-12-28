---
gusta-kind: ideation
---
# IDEATION chat-without-workspace
> st:converted@261228 | stage:3 | A conversation is only an AI session: a worktree is made when coding work starts and removed when it ends

## vision
Measured 261228: one project held 64 worktree folders, 15.6 G, of which 13.0 G were installed dependencies. 45 folders belonged to delegated sessions, 37 of them clean with a single report commit that never lands. Conversations held 6 folders.
The owner's words: "Separate the conversation from the worktree. A worktree is made when coding work starts and is closed when it ends. A conversation is just an AI session."
Core value: the number of folders follows the coding work in progress, not the number of conversations or of sessions that ever ran.

## explored
- [x] A folder removed once its commits are on the remote ← the owner: work that goes on would be fetched again at once; the remote is a periodic copy, and the land branch decides
- [x] Shared installed dependencies across worktrees ← a separate change, not asked for here
- [x] Previews ← closing ended previews is planned already
- [o] The session worktrees kept by one report commit made after their landing are removed with that commit ← the owner's choice → ARCH-33 at r75

## shape
- flow: message → the conversation reads in the project's folder → coding work starts → work folder made → commit, push, land → folder removed → the conversation goes on
- v1: conversations and delegated sessions / not: previews, shared dependencies, a size limit

## views
- -

## prototype
- -

## domains
- [o] WEB: a conversation without a folder of its own, and a work folder for its changes (WEB-41, WEB-6) →WEB
- [o] ARCH: no report commit after a landing, and the removal of the session worktrees one such commit kept (ARCH-33) →ARCH

## open
- -
