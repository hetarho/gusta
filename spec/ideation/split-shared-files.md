---
gusta-kind: ideation
---
# IDEATION split-shared-files
> st:open@261229 | stage:0 | The files that many tasks share are split by feature, so that more lanes can run at once

## vision
Measured on 261229: of 50 recent tasks that declare files, 40 are connected through shared ones. Without the ten most shared files the largest connected set is 10. Most shared: src/vibe-cli.mjs and src/web-contract.mjs (7 tasks each), web/src/i18n/strings.ts and src/web-rooms.mjs (6 each).

## explored
- [o] Do it after the running Yammy work has landed ← that work changes the same files
- [?] Which files to split, and along which features

## shape
- flow: -
- v1: - / not: a change of behaviour

## views
- -

## prototype
- -

## domains
- -

## open
- Which files are split first?
