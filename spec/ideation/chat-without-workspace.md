---
gusta-kind: ideation
---
# IDEATION chat-without-workspace
> st:ready@261228 | stage:1 | A conversation is only an AI session: a worktree is made when coding work starts and removed when it ends

## vision
Measured 261228: one project held 64 worktree folders, 15.6 G, of which 13.0 G were installed dependencies. 45 folders belonged to delegated sessions, 37 of them clean with a single report commit that never lands. Conversations held 6 folders.
The owner's words: "Separate the conversation from the worktree. A worktree is made when coding work starts and is closed when it ends. A conversation is just an AI session."
Core value: the number of folders follows the coding work in progress, not the number of conversations or of sessions that ever ran.

## explored
- [x] A folder removed once its commits are on the remote ← the owner: work that goes on would be fetched again at once; the remote is a periodic copy, and the land branch decides
- [x] Shared installed dependencies across worktrees ← a separate change, not asked for here
- [x] Previews ← closing ended previews is planned already
- [?] The session worktrees already kept by one report commit made after their landing (measured 261228: 37, 9.0 G): removing them deletes that commit, here and on the remote

## shape
- flow: message → the conversation reads in the project's folder → coding work starts → work folder made → commit, push, land → folder removed → the conversation goes on
- v1: conversations and delegated sessions / not: previews, shared dependencies, a size limit

## views
- -

## prototype
- -

## domains
- [o] WEB: WEB-41 at r86
- [o] ARCH: ARCH-33 at r74

## open
- Are the session worktrees that hold nothing but a report commit made after their landing removed, once or as a rule?
