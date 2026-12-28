---
gusta-kind: ideation
---
# IDEATION sketch-preview-unsaved
> st:open@261228 | stage:1 | An open sketch preview is found in the room's Sketch view, or the owner and the session are told at once why it is not there

## vision
Reported on 261228 against 0.29.0: wireframes were written under `.tmp/sketch/<slug>/` and served with `vibe sketch serve <slug>`. The preview address opened, but the room's Sketch view did not show the sketch and gave no reason.
Cause as reported: the Sketch view reads only records saved under `spec/ideation/` and published to the plan branch. The record was saved before the wireframe files existed, and the later publish failed, so there was no record. The session missed the notice of the failed save, and the owner could not learn the reason from the screen.
Core value: while a preview is open, the owner finds it in the Sketch view or reads why it is absent, and the session is told at the command that caused it.

## explored
- [o] The Sketch view does not hide an open sketch preview that has no matching saved record: it says "preview only, not saved yet" and shows the address ← the owner's request on 261228
- [o] `vibe sketch serve` says that the Sketch view does not show the sketch yet and to run `sketch save`, when no saved record exists or the saved one differs from the wireframes ← the owner's request on 261228
- [o] `vibe sketch save` warns when it copied no wireframe ← the owner's request on 261228
- [o] `vibe sketch save` reports format errors of the document at the save ← the owner's request on 261228; the error surfaced only at `vibe push`
- [?] A format error at `sketch save`: recommended is to report the lines and still save and publish, because the save must never be skipped →~ARCH-38; alternative is to refuse the save
- [?] Picture files: recommended is that `sketch serve` serves `.webp` and the other common picture types, and names at start every file of a type it does not serve; alternative is the notice alone ← `.webp` was answered 404; the save keeps html, css and svg only, so a picture is seen on the preview and not kept
- [?] How the Sketch view shows the unsaved preview: a-notice or b-hang (see views)

## shape
- flow: wireframes written → `sketch serve`(saved and same | not saved or different ⇒ says so) → `sketch save`(no wireframe ⇒ warning | format error ⇒ reported) → Sketch view(saved ⇒ exhibited | preview only ⇒ shown as unsaved with its address)
- v1: the unsaved state in the Sketch view, the three notices of `sketch serve` and `sketch save`, picture files on `sketch serve` / not: the Showcase view, a save done by `sketch serve` itself

## views
- -

## prototype
- -

## domains
- [?] HYPER: HYPER-53 (an open sketch preview without a saved record in the Sketch view)
- [?] ARCH: what `sketch serve` and `sketch save` tell the session, and the file types `sketch serve` answers

## open
- Which wireframe is kept: a-notice (the unsaved preview is a notice with its address, not a topic and not counted; recommended) or b-hang (the unsaved preview hangs in the frame as a topic and is counted)?
- Does a format error refuse the save or only get reported?
- Does `sketch serve` serve `.webp` and other pictures, or only name the unsupported files at start?
