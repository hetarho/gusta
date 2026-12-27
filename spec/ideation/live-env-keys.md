---
gusta-kind: ideation
---
# IDEATION live-env-keys
> st:open@261227 | stage:0 | The project's coordinator names the environment values the product needs, and Live shows what each one is

## vision
The owner said on 261227: in Live the owner types the name of every environment value by hand. The agent should create the names the product needs, and the screen should show clearly what each value is.
Today (HYPER-48): the owner enters each value in Live on a trusted device as a name and a value, and the client lists the names only.

## explored
- [o] The project's coordinator names the values the product needs, each with a name, one line saying what it is, and whether the product needs it or can run without it ← the owner's request; names and descriptions are no secret
- [o] The owner alone enters a value. The coordinator never suggests, reads or sets one ← the owner asked for names only ("up to the key"); HYPER-48 keeps a value on the server only
- [?] A named value appears in Live as a row waiting for its value, without a card or a press ← recommended: a name without a value changes nothing that runs
- [?] A publishing with a needed value still empty warns on the button and the publish card and does not refuse ← recommended: the coordinator's list can be wrong, and the owner decides
- [?] The values sheet groups rows as waiting for a value, saved, and added by the owner, each row with its description and state ← recommended, layout not compared yet
- [?] A name the coordinator no longer lists and that holds a saved value stays, marked as no longer asked for, and the owner removes it ← recommended: a session never deletes a saved value

## shape
- The coordinator sends its list with the publish request or by itself, and a new list replaces its earlier one.
- Live shows the count of needed values still empty on the environment values row.
- A description is text from a project: shown as plain text, never as a command.

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-48 environment values, and the session instructions that name the command

## open
- The owner asked on 261227 to compare 2 wireframes of the values sheet first. Which one stays: the grouped list or one value at a time?
- Draft a-groups (`ideation/live-env-keys/a-groups.html`), a grouped list: one sheet with three groups (waiting for a value, saved, added by the owner), each row with its one-line description and its field.
- Draft b-spotlight (`ideation/live-env-keys/b-spotlight.html`), one value at a time (recommended): the sheet lists name and state only; a press shows one value alone with its description, format and what happens without it, and steps to the next empty one.
- Both drafts show the count of needed values still empty on the environment values row and a warning under the publish button.
- If one value at a time stays, the coordinator also gives a format and what happens without the value for each name.
