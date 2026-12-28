---
gusta-kind: ideation
---
# IDEATION release-ledger
> st:converted@261227 | stage:3 | A record of what waits for a deploy and what each deploy held, and a page that shows it

## vision
The owner has no view of Git branches and does not need one. The owner needs to know which version of the product is out, what state it is in, what waits for the next deploy and what each patch held. Owner's request: mark what waits for a deploy in a document or a database, bring that record up to date when a deploy happens, and let one page read it and show the current product version, its state, what waits for the next patch and the notes of each patch. GUSTA need not show branches: this record is a rule of its own.

## explored
- [o] Scope: a GUSTA rule for every project that GUSTA manages ← the owner chose it over a habit of this repository alone
- [x] A habit of this repository alone ← it could not enter the CLI or a screen and would be kept by hand
- [o] The record is a document in the project's Git ← it travels with the code and needs no server
- [x] A database ← it would live on one machine and need a server to read
- [o] One file with a waiting part and one part per release
- [o] The closing session writes one line per task for the owner, in cfg.lang, and the CLI enters it ← a task title is written for the session that builds it
- [x] The task's title as the entry ← kept only as the fallback where no line was handed
- [o] Released means the release branch moved; the CLI moves the waiting part under the release in that step
- [x] Released means CI passed or the package was published ← reading them needs a service outside the project
- [o] The page is one line at the top of a hyper room's Live that opens the record; a hosted product also shows which release is published
- [x] A view of its own in the room, or a terminal command ← no new menu; the document itself is readable
- [x] Wireframes and a prototype ← the owner took the named arrangement and skipped both

## shape
- flow: task done → closing lands it → waiting entry written → owner asks for a deploy → `vibe deploy` → waiting entries move under the new version → page shows version, state, waiting, history
- v1: the record, its update at closing and at deploy, one page that reads it / not: a view of branches or commits

## views
- -

## prototype
- -

## domains
- [o] ARCH: the release record, who writes it and when →ARCH
- [o] HYPER: the page of a room that shows it →HYPER

## open
- -
