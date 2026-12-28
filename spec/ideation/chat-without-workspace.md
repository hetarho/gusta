---
gusta-kind: ideation
---
# IDEATION chat-without-workspace
> st:open@261228 | stage:0 | A conversation is only an AI session: a worktree is made when coding work starts and removed when it ends

## vision
Measured 261228: one project held 64 worktree folders, 15.6 G, of which 13.0 G were installed dependencies. 45 folders belonged to delegated sessions, 37 of them clean with a single report commit that never lands. Conversations held 6 folders.
The owner's words: "Separate the conversation from the worktree. A worktree is made when coding work starts and is closed when it ends. A conversation is just an AI session."
Core value: the number of folders follows the coding work in progress, not the number of conversations or of sessions that ever ran.

## explored
- [o] A conversation has no worktree of its own ← the owner's words
- [o] A worktree is made when coding work starts and removed when it ends ← the owner's words
- [?] Where a conversation runs: the project's folder, read only, for every conversation of the room, the first one too ← one rule for all; today the first conversation edits there
- [?] What starts coding work: a delegated session (it makes its own worktree already) and a direct edit asked for in a conversation, which asks the CLI for a work folder first
- [?] What ends coding work: the work has landed, or it is committed and its branch is on the remote with nothing changed in the folder. The folder goes at once, without the wait of one hour. Work not landed stays on its remote branch and a new folder is made from that branch when the work goes on ← the owner earlier: "push it and delete it"; it widens what is deleted, so the owner decides
- [?] Never removed, as today: a folder with a changed or untracked file, one whose push failed, one in which a session or a turn works
- [?] The same end rule for the folders of delegated sessions: a report commit that is on the remote session branch no longer keeps a folder
- [x] Shared installed dependencies across worktrees ← a separate change, proposed earlier, not asked for here
- [x] Previews ← closing ended previews is planned already

## shape
- flow: message → the conversation reads in the project's folder → coding work starts → work folder made → commit, push, land → folder removed → the conversation goes on
- v1: conversations and delegated sessions / not: previews, shared dependencies, a size limit

## views
- -

## prototype
- -

## domains
- [?] WEB-41: workspaces belong to coding work, not to conversations
- [?] ARCH-33: when a folder whose work has not landed may go
- [?] WEB-25, ARCH-18: check for wording that ties a conversation to a workspace

## open
- Does the owner accept the recommended package: one read-only folder for every conversation, the folder removed once its work is on the remote, and the same rule for delegated sessions?
