---
gusta-kind: ideation
---
# IDEATION project-family
> st:open@261230 | stage:0 | Projects of one owner look like one family of apps by sharing design and resources

## vision
The owner: "I have projects that I want to look like family apps, so make a feature that shares design and resources between projects."
Today each project holds its own colours, fonts and artwork, and nothing carries a change from one project to another. Global taste principles reach every project, but they are words, not values or files.
Core value: a look decided once reaches every member, and each member still chooses when to take it.

## explored
- [?] How alike the members look: a shared base with a character of its own for each app (recommended), one identical look, or shared resources alone
- [?] The family is a Git repository of its own that the members read (recommended) ← it has a history and a version, reaches other devices, and no member depends on the folder of another
- [?] A member keeps a copy of the shared files at a recorded family version (recommended) ← it builds and deploys without the family repository; a live link would change a product without a check
- [?] Values and files are shared, component code is not (recommended) ← a survey of three projects on one server found three different UI stacks, while two already kept their colours in a CSS token file
- [?] A family change arrives in each member as a proposal that the owner adopts there (recommended) ← VISION-3; automatic application could break a screen unseen

## shape
- flow: make a family(from an existing project | from nothing) → join projects → each member gets the shared files and a task to apply them → change the family → each member shows that a newer version waits → adopt per member
- shared: design tokens (colour, type, spacing, radius, motion), logos, icons, fonts and artwork, and the design principles in words, which planning and implementation sessions read
- a member may override a shared value, and the override is recorded with its reason so that an update keeps it
- a member can offer a value or a file of its own to the family
- the core CLI and the skills give all of it →=ARCH-43; a screen may show it later
- v1: make, join, leave, status, update, offer / not: shared component code, sharing between different owners, a screen in the web client, automatic application

## views
- -

## prototype
- -

## domains
- [?] FAMILY: what a family holds, membership, versions, overrides and updates
- [?] ARCH: where the family is kept and how a member records its version

## open
- How alike should the members look?
- Which existing project gives the first look, or does it start from nothing?
- Are fonts and artwork with a licence limited to one product kept out of the family?
