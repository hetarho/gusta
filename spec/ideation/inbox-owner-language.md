---
gusta-kind: ideation
---
# IDEATION inbox-owner-language
> st:ready@261226 | stage:3 | The owner reads every waiting question in the language they chose

## vision
The owner said on 261226: the Progress screen has piled up and they cannot tell what to do. Their request, in their words: save questions only in the language the user chose, or else build a translation feature.
Measured on 261226 in this project (cfg.lang ko): the inbox holds 562 lines, all written in 2612. 133 are in English (decided 82, suggest 35, parked 16) and 429 in Korean. By kind: decided 388, suggest 132, parked 42.
No rule names the language of an inbox line today: FORMAT gives cfg.lang to interviews, confirmations and reports, and the unit prompt (`skills/gusta-start/references/unit.md`) asks for one inbox line without naming a language.

## explored
- [o] Write every new inbox line in cfg.lang, and translate the saved lines once on the owner's request ← the owner chose it on 261226 over the rule alone and over translation on the screen; it removes the cause and the lines already saved without a model call at every read
- [x] The rule for new lines alone ← not chosen; the 133 saved lines in English would stay
- [x] Translate on the screen ← not chosen; it adds a model call to the read of Progress, which has none today (HYPER-42)
- [?] The Progress screen separates what needs the owner's answer from what is only a record

## shape
- Stages 2 and 3 were skipped: the chosen direction has no screen to compare.
- The translation is a session's work, and the CLI only replaces the text of the lines in one write.

## views
- -

## prototype
- -

## domains
- [o] ARCH: the language of an inbox line and the translation of saved lines →ARCH-35
- [?] HYPER: HYPER-42 and HYPER-45, if the screen separates answers from records

## open
- "Cannot tell what to do" is a second problem beside the language: 388 of the 562 lines are decided lines that already went ahead with the recommendation, and only 42 parked lines hold work. Does the owner want the screen to separate what needs an answer from what is only a record?
