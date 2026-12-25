---
gusta-kind: ideation
---
# IDEATION chat-plain-ui
> st:open@261225 | stage:3 | The room's chat returns to a plain chat shape with a clear hierarchy, and status leaves the message flow

## vision
The owner reads the room on a phone. The night gallery mood and the wall image are liked, but the details feel cheap: every surface has the same notched frame and the same colour, so an answer, a status line, a plan and a warning read as one level. Status, plan and notices take room inside the conversation. The owner wants an ordinary chat shape with a real hierarchy, and a design system for buttons, the agent status and the plan that is designed anew.

## explored
- [o] Remove the notched and curved frame details from messages, choices, cards, buttons and the composer, and return to an ordinary chat shape ← the owner: "delete all the odd curved border details and restore a normal chat UI"
- [o] Keep the background wall image and the overall dark and gold mood ← the owner: "the background image is good", "the overall mood is good"
- [o] Answers, the owner's messages, status, plan and notices or warnings get visibly different levels and colours ← the owner: they all look like the same level and colour
- [o] Passing notices (server behind, "the room is working") appear as toasts and take no room in the content ← the owner
- [o] The agent status and the plan move out of the message flow to a place of their own, and buttons, status and plan are designed anew ← the owner: "status should float somewhere else, it takes room in the chat for nothing"
- [o] Compare six design systems as code: three built from image pieces by codex, three in CSS alone, each shown in a preview ← the owner asked for this split
- [o] The three behaviour defects (tab row gone after a new conversation, tab spinner not turning, tab row and Yammy button shown only after a tap) are fixed now and apart from the look ← the owner: "run the bugs right away"; delegated as loop uifix
- [o] The open conversations look like browser tabs in the Chrome sense ← the owner: "the tabs do not look like tabs"
- [o] One type scale across the Chat, Previews and Progress views ← the owner: the text sizes differ between the views
- [o] The kept smoked glass system is too big and its readability is ambiguous: a last round of four variants improves density, legibility, data hierarchy, showing only what is needed, and UX ← the owner: "it only won because the others were far worse"
- [o] The real implementation covers all four themes of the client ← the owner
- [o] It should feel like a chat: the owner's messages leave some room at the left and the agent's answers leave some room at the right ← the owner, on choosing the final variant
- [?] Whether the new system also replaces the frames on Previews, Progress, Live and the lobby, or the chat alone

## shape
- flow: owner(six previews) → picks one system → HYPER updated → tasks
- v1: the room's Chat view on a phone — tabs, answer, owner message, choices, status, plan, Yammy button, toasts, composer / not: behaviour defects (loop uifix), new features

## views
- -

## prototype
- [o] answer-first: smoked glass at a denser size, the conversation as the screen with one thin line above and below, gold only for what can be pressed or is chosen, Chrome-like conversation tabs, one type scale, all four themes → sketch/chat-answer-first
- [x] smoked-glass: the earlier, larger smoked glass kept as sketch/chat-plain-ui ← the owner found its elements too big and its readability ambiguous
- [x] compact-calm: smoked glass at messenger size with status, Plan and Yammy on one line ← the owner chose the answer first
- [x] what-needs-me: gold only for what waits for the owner, closed questions folded ← the owner chose the answer first
- [x] free-hand-audit: the view switch inside the header after a designer's audit ← the owner chose the answer first
- [x] round-one: brass and paper, lamp light, tickets and labels, quiet standard, gilt hairline ← the owner said every variant looked like a plain CSS version
- [x] paper-on-wall: tickets and labels raised to a finished system ← the owner chose smoked glass
- [x] lit-exhibit: imagery by one model refined by another ← the owner chose smoked glass
- [x] curator-catalogue: a printed catalogue of paper, linen and brass ← the owner dropped it after seeing its preview
- [x] painted-canvas: the turn as a canvas painted as the Plan advances ← the owner chose smoked glass

## domains
- [o] HYPER: the smoked glass look of the web client. The kept prototype reports that it changes HYPER-15 (text sizes, glass instead of frames, plates and tickets), HYPER-24 and HYPER-27 (the new-conversation button moves to the tab row), HYPER-28 and HYPER-39 (the tab line and the Yammy line stay, the Yammy button is tinted), HYPER-36 (plan and times in the status pill and its sheet), HYPER-37 (materials) and HYPER-43 (the room menu gains New conversation)

## open
- From Previews and Progress the prototype reaches a new conversation in two taps through the room menu: keep that, or keep a button in the header on those views
- The prototype's type scale and 44 px controls also change Settings, notices and the lobby: confirm on a phone after it is built
