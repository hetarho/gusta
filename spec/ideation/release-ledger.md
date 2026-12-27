---
gusta-kind: ideation
---
# IDEATION release-ledger
> st:open@261227 | stage:0 | A record of what waits for a deploy and what each deploy held, and a page that shows it

## vision
The owner has no view of Git branches and does not need one. The owner needs to know which version of the product is out, what state it is in, what waits for the next deploy and what each patch held. Owner's request: mark what waits for a deploy in a document or a database, bring that record up to date when a deploy happens, and let one page read it and show the current product version, its state, what waits for the next patch and the notes of each patch. GUSTA need not show branches: this record is a rule of its own.

## explored
- [o] Scope: a GUSTA rule for every project that GUSTA manages ← the owner chose it over a habit of this repository alone
- [x] A habit of this repository alone ← it could not enter the CLI or a screen and would be kept by hand
- [?] The record is a document in the project's Git, not a database ← recommended. It travels with the code to every machine, needs no server and is read without a model call
- [?] One file holds both parts: a waiting section at the top and one section per released version below ← recommended. This repository's CHANGELOG.md already has the released part in that shape, and `gusta update` reads it
- [?] The CLI writes the waiting part at closing, when finished work reaches the land branch, one line per task in the owner's words ← recommended
- [?] `vibe deploy` moves the waiting part under the new version with its date, in the version commit ← recommended. One step, so the record cannot lag behind the deploy
- [?] The page is a view of a hyper room, read as the Sketch view is: no model call, starts nothing, changes nothing ← recommended
- [?] "State" on the page: waiting for a deploy, deployed, and whether the release branch's CI passed or the hosted product was published

## shape
- flow: task done → closing lands it → waiting entry written → owner asks for a deploy → `vibe deploy` → waiting entries move under the new version → page shows version, state, waiting, history
- v1: the record, its update at closing and at deploy, one page that reads it / not: a view of branches or commits

## views
- -

## prototype
- -

## domains
- [?] ARCH: the release record, who writes it and when
- [?] HYPER: the page of a room that shows it

## open
- What counts as deployed: the release branch moved, its CI passed (the package is on npm), or the hosted product was published in Live?
- Where the page lives: a part of Live, a view of its own in the room, or also a command in the terminal?
- Who writes the words of a waiting entry: the task's own title, or a line the closing session writes for the owner?
