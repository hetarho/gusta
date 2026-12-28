---
gusta-kind: ideation
---
# IDEATION sketch-preview-unsaved
> st:converted@261228 | stage:3 | An open sketch preview is found in the room's Sketch view, or the owner and the session are told at once why it is not there

## vision
Reported on 261228 against 0.29.0: wireframes were written under `.tmp/sketch/<slug>/` and served with `vibe sketch serve <slug>`. The preview address opened, but the room's Sketch view did not show the sketch and gave no reason.
Cause as reported: the Sketch view reads only records saved under `spec/ideation/` and published to the plan branch. The record was saved before the wireframe files existed, and the later publish failed, so there was no record. The session missed the notice of the failed save, and the owner could not learn the reason from the screen.
Core value: while a preview is open, the owner finds it in the Sketch view or reads why it is absent, and the session is told at the command that caused it.

## explored
- [o] The Sketch view does not hide an open sketch preview that has no matching saved record: it says "preview only, not saved yet" and shows the address ← the owner's request on 261228
- [o] `vibe sketch serve` says that the Sketch view does not show the sketch yet and to run `sketch save`, when no saved record exists or the saved one differs from the wireframes ← the owner's request on 261228
- [o] `vibe sketch save` warns when it copied no wireframe ← the owner's request on 261228
- [o] `vibe sketch save` reports format errors of the document at the save ← the owner's request on 261228; the error surfaced only at `vibe push`
- [o] A format error at `sketch save` is reported with its lines and the save still commits and publishes ← recommended on 261228 and not objected to; a refused save leaves no record, which is the reported failure
- [x] A format error refuses the save ← the save must never be skipped →~ARCH-38
- [o] `sketch serve` serves `.webp` and the other common picture types, and names at start every file of a type it does not serve ← recommended on 261228 and not objected to; `.webp` was answered 404. The save keeps html, css and svg only, so a picture is seen on the preview and not kept
- [o] The notice's button to the conversation that made the sketch prepares a request to save it in the input box ← the owner's choice on 261228; the owner asked whether the chat can then fix it by itself

## shape
- flow: wireframes written → `sketch serve`(saved and same | not saved or different ⇒ says so) → `sketch save`(no wireframe ⇒ warning | format error ⇒ reported) → Sketch view(saved ⇒ exhibited | preview only ⇒ shown as unsaved with its address)
- v1: the unsaved state in the Sketch view, the three notices of `sketch serve` and `sketch save`, picture files on `sketch serve` / not: the Showcase view, a save done by `sketch serve` itself
- Stage 3 was skipped: the chosen wireframe leaves no question of movement, feel or speed.

## views
- [o] a-notice: the unsaved preview is a notice with its name, "preview only", its address, Open and a button to the conversation that made it; it is no topic and is not counted → sketch-preview-unsaved/a-notice.html
- [x] b-hang: the unsaved preview hangs in a dashed frame as a topic and is counted ← not chosen; it looks sound without a save and hides the failed save again, and it vanishes without a word when the preview closes

## prototype
- -

## domains
- [o] HYPER: an open sketch preview without a saved record in the Sketch view (HYPER-53) →HYPER
- [o] ARCH: what `sketch serve` and `sketch save` tell the session, and the file types `sketch serve` answers (ARCH-40) →ARCH

## open
- -
