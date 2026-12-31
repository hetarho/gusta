---
gusta-kind: ideation
---
# IDEATION live-open-values
> st:converted@261231 | stage:4 | The project's coordinator reads and changes the environment values that are not secret

## vision
The owner said on 261231: the agent cannot adjust environment values at all now. Let it change them unless they are private, like an API key.
Today (WEB-48): the coordinator names the values, and only the owner enters one. No value is shown again after it is saved.

## explored
- [o] The coordinator reads and changes a value that is not secret. A secret value stays with the owner alone ← the owner's request
- [o] A value is secret unless it is marked open. The coordinator marks a value open when it names it ← recommended: a forgotten mark then hides a value and leaks none
- [o] A value saved as secret, every value saved before this change included, becomes open only by the owner, who types it anew ← recommended: otherwise a session could open an API key by naming it again
- [o] The server refuses as open a name that reads like a credential (key, token, secret, password) and a value that holds one, such as an address with a password in it ← recommended: guards against a wrong mark
- [o] The coordinator sets an open value without a card, and it applies from the next publishing, which the owner presses ← recommended: the press stays the gate
- [o] Live shows an open value, who changed it last and the value before, and the owner takes the change back ← recommended

## shape
- The coordinator sets an open value by a command of `gusta web live values`. Reading the state prints open values and never a secret one.
- The owner changes an open value in Live, and also turns it secret there.
- v1 leaves out: the environment of project sessions and previews, and removing a value by a session.

## views
- [o] b-two-shelves: open values as cards with the value large and the coordinator's last change with a way back, secret values in a locked list below → live-open-values/b-two-shelves.html
- [x] a-one-list: one list with open values at the end of their line ← the owner chose the other; a change by the coordinator is seen only after a press

## prototype
- -

## domains
- [o] WEB: environment values, WEB-48 with its two constraints, and the store in ARCH-32 →WEB

## open
- -
