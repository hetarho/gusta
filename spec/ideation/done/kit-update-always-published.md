---
gusta-kind: ideation
---
# IDEATION kit-update-always-published
> st:converted@261228 | stage:3 | A GUSTA install or update of a project always reaches the remote

## vision
The owner pressed Update in a room and the commits stayed local: the project's folder stood on an old branch whose SETTINGS has no `push`, while the land branch has `push: true`. The card said only that the commit was not published, and nothing about the commit on the land branch. The owner wants the update of GUSTA to reach the remote every time.

## explored
- [o] The commit on the land branch is pushed whenever the project has a remote and the remote land branch stood at the commit before it ← the owner asked for it in so many words ("always")
- [o] When the local land branch holds other commits the remote lacks, the update pushes nothing and the card says why ← the push would publish work that is not the update's
- [o] The commit on the folder's branch is pushed only when that branch is on the remote already; the update creates no remote branch ← a local branch the owner never published stays the owner's
- [o] The card says for the land branch too whether its commit was published ← "the land branch got it" read as published
- [o] A project whose `push` is off is pushed all the same ← the owner chose it over reading the setting from the land branch
- [x] Read the `push` setting from the land branch and obey it ← the owner wants the update on the remote in every project

## shape
- flow: Update pressed → commit on the folder's branch → commit on the land branch → push(land | folder's branch when on the remote) → card names what was published and what was not
- v1: install, update and the install for one tool / not: updating every project by itself after the server's GUSTA changed

## domains
- [o] HYPER: HYPER-46 replaces "The commits are published only as the project's push setting says"; the card's lines on publishing →HYPER
- [x] HYPER: the update without the press, deferred to ideation/project-kit-auto-update ← the owner asked for the push apart from it

## open
- -
