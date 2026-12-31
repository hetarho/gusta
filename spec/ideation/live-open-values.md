---
gusta-kind: ideation
---
# IDEATION live-open-values
> st:open@261231 | stage:1 | The project's coordinator reads and changes the environment values that are not secret

## vision
The owner said on 261231: the agent cannot adjust environment values at all now. Let it change them unless they are private, like an API key.
Today (HYPER-48): the coordinator names the values, and only the owner enters one. No value is shown again after it is saved.

## explored
- [o] The coordinator reads and changes a value that is not secret. A secret value stays with the owner alone ← the owner's request
- [?] A value is secret unless it is marked open. The coordinator marks a value open when it names it ← recommended: a forgotten mark then hides a value and leaks none
- [?] A value saved as secret, every value saved before this change included, becomes open only by the owner, who types it anew ← recommended: otherwise a session could open an API key by naming it again
- [?] The server refuses as open a name that reads like a credential (key, token, secret, password) and a value that holds one, such as an address with a password in it ← recommended: guards against a wrong mark
- [?] The coordinator sets an open value without a card, and it applies from the next publishing, which the owner presses ← recommended: the press stays the gate
- [?] Live shows an open value, who changed it last and the value before, and the owner takes the change back ← recommended

## shape
- The coordinator sets an open value by a command of `gusta web live values`. Reading the state prints open values and never a secret one.
- The owner changes an open value in Live, and also turns it secret there.
- v1 leaves out: the environment of project sessions and previews, and removing a value by a session.

## views
- -

## prototype
- -

## domains
- [o] HYPER: environment values, HYPER-48 with its two constraints, and the store in ARCH-32 →HYPER

## open
- Which view stays: one list, or two shelves?
- Do the recommended rules for what counts as secret hold?
