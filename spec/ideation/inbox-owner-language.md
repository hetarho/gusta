---
gusta-kind: ideation
---
# IDEATION inbox-owner-language
> st:open@261226 | stage:0 | The owner reads every waiting question in the language they chose

## vision
The owner said on 261226: the Progress screen has piled up and they cannot tell what to do. Their request, in their words: save questions only in the language the user chose, or else build a translation feature.
Measured on 261226 in this project (cfg.lang ko): the inbox holds 562 lines, all written in 2612. 133 are in English (decided 82, suggest 35, parked 16) and 429 in Korean. By kind: decided 388, suggest 132, parked 42.
No rule names the language of an inbox line today: FORMAT gives cfg.lang to interviews, confirmations and reports, and the unit prompt (`skills/gusta-start/references/unit.md`) asks for one inbox line without naming a language.

## explored
- [?] Write every new inbox line in cfg.lang: a rule in FORMAT and in the texts every delegated session reads ← no model call, and it stops new lines in another language; it does not change the 133 lines already saved
- [?] Translate on the screen: the Progress screen shows a line in the owner's language and keeps the original ← it covers the lines already saved and a later change of language; it needs a model call, and the server reads Progress without a model today (HYPER-42)
- [?] Translate the saved lines once with a command ← it covers the 133 lines; it rewrites lines on the coordination branch and changes their ids

## shape
- -

## views
- -

## prototype
- -

## domains
- [?] FORMAT language rule (cfg.lang) and the inbox line, the unit prompt, HYPER-42 (Progress reads without a model).

## open
- Which direction: the rule for new lines only, the rule plus one translation of the saved lines, or translation on the screen?
- "Cannot tell what to do" is a second problem beside the language: 388 of the 562 lines are decided lines that already went ahead with the recommendation, and only 42 parked lines hold work. Does the owner want the screen to separate what needs an answer from what is only a record?
