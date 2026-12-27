---
gusta-kind: ideation
---
# IDEATION kit-update-always-published
> st:open@261227 | stage:0 | A GUSTA install or update of a project always reaches the remote

## vision
The owner pressed Update in a room and the commits stayed local: the project's folder stood on an old branch whose SETTINGS has no `push`, while the land branch has `push: true`. The card said only that the commit was not published, and nothing about the commit on the land branch. The owner wants the update of GUSTA to reach the remote every time.

## explored
- [o] The commit on the land branch is pushed whenever the project has a remote and the remote land branch stood at the commit before it ← the owner asked for it in so many words ("always")
- [o] When the local land branch holds other commits the remote lacks, the update pushes nothing and the card says why ← the push would publish work that is not the update's
- [o] The commit on the folder's branch is pushed only when that branch is on the remote already; the update creates no remote branch ← a local branch the owner never published stays the owner's
- [o] The card says for the land branch too whether its commit was published ← "the land branch got it" read as published
- [?] Whether a project whose `push` is off on the land branch is pushed all the same, or the setting is read from the land branch and obeyed

## shape
- flow: Update pressed → commit on the folder's branch → commit on the land branch → push(land | folder's branch when on the remote) → card names what was published and what was not
- v1: install, update and the install for one tool / not: updating every project by itself after the server's GUSTA changed

## domains
- [?] HYPER-46: replaces "The commits are published only as the project's push setting says"; the card's lines on publishing

## open
- Does "always" include a project whose `push` setting is off, or is the fix that the setting is read from the land branch?
- Updating every hosted project by itself after the server's GUSTA changed: the owner believed it existed. HYPER-46 has only the workspaces of conversations follow the land branch by themselves. Asked apart from this.
