---
gusta-kind: ideation
---
# IDEATION choice-multi-select
> st:converted@261227 | stage:3 | Answer a coordinator's question that takes several options at once with buttons

## vision
The owner asked on 261227 whether the answer buttons can take several options at once, and then asked to plan it.
Today a question that needs several answers is asked in text →~ARCH-23, so the owner types what could be ticked.
Core value: the owner answers "which of these" with a few presses and one send, as fast as a one-answer question.

## explored
- [o] The coordinator marks a question as taking several options. The buttons toggle, and a Send button sends the ticked ones together ← nothing is sent before Send, so one press on an option no longer answers
- [o] The message sent is the ticked options, one per line, in the order of the question ← it reads as a typed answer and each line can be matched to its option afterwards
- [o] Send needs at least one ticked option. "None of these" is typed, or is asked as a question of its own ← an empty message is no answer
- [o] The same limits as a one-answer question: 2 to 6 options of one line, at most 80 characters ← one rule for both kinds
- [o] The sent message counts as the owner's typed answer, for consent too, as a pressed button does →~ARCH-14 ← the owner presses Send. One Send can agree to several named things at once
- [o] The hyper orchestrator's web client and the editor's Chat show it. The terminal Chat keeps the numbered list ← the same split as today
- [o] After the answer every chosen option is marked ← follows the one-answer rule

## shape
- flow: coordinator(question marked as several) → owner ticks options → Send → one message with the ticked options → options stay in view, chosen ones marked
- v1: ticking, Send, marking the chosen ones, web client and editor Chat / not: an "other" field with free text, a minimum or maximum number of ticks set by the question, ordering the options

## views
- -

## prototype
- -

## domains
- [o] ARCH: a question that takes several options replaces the rule against choosing several at once (ARCH-23) →ARCH

## open
- -
