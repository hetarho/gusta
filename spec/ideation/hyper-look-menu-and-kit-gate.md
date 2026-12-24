---
gusta-kind: ideation
---
# IDEATION hyper-look-menu-and-kit-gate
> st:ready@261224 | stage:3 | The web client wears the renewed site's look in four themes, shows GUSTA settings and the inbox, and holds a project's chat until GUSTA is installed and current

## vision
The web client still looks like a plain chat tool beside the renewed site, the owner cannot read or change GUSTA settings or read the inbox from the phone, and a project room starts work on a project whose GUSTA is missing or behind. The owner wants the client to feel like the same building as the site, to reach settings and the inbox from every room, and to be led to install or update before working.

Owner's request (261224), three lines:
1. Following the homepage renewal, bring its tone and manner into the gusta hyper UI as it is, use its resources where they fit, and offer four themes.
2. There is no way to see GUSTA settings or the inbox: provide a UI. Probably a hamburger button at the top right. Global settings: a GUSTA settings entry under the lobby's Settings. Arrange radio buttons or button groups well so it looks refined.
3. When GUSTA is absent or has an update, block the project chat and design the UX so the owner installs or updates first and then works.

## explored
- [o] Four themes are the site's four wallpapers (walnut, midnight, forest, ebony); the site's values per wallpaper become the client's colour roles.
- [?] Default theme: walnut, the one nearest to today's look. Today's clay default (HYPER-15) is not kept as a fifth theme. Recommended.
- [?] The chosen theme is kept on the server for the owner and every paired device shows it. Alternative: per device. Recommended: server.
- [o] Site resources: the wallpaper photographs dress the sign-in and pairing screens, the lobby's top and empty states. The conversation itself stays on a flat surface so text keeps 4.5:1.
- [o] Tone: the site's serif display face is allowed for display-size titles only (lobby title, empty states, sheet titles). Body, bubbles and controls keep today's typeface and sizes. Changes HYPER-15, which bans the site's display faces.
- [o] The chat layout keeps its rounded corners (HYPER-15).
- [o] A menu button at the top right of a room opens a bottom sheet: project settings, inbox, Yammy, new conversation and past conversations. Settings and the inbox open as tall sheets over the conversation. ← owner chose sheets (261224) over a side drawer and a separate manage screen
- [o] Project settings screen: every key of the settings registry, grouped by purpose, a choice key as a button group, an on/off key as a switch, free text as a field. A change is saved at once and can be undone from the same row. The `agents` policy keeps its existing sheet (ARCH-9).
- [o] Global settings: the lobby's Settings gains a GUSTA settings section for the values that apply to every project. A project row shows when it overrides the global value.
- [o] Inbox screen: the project's inbox grouped by kind (waiting, parked, decided, suggest), newest first, paged. The owner can mark a line as confirmed. Changing a decision is done by sending the line into the chat. Deleting many at once is left out of v1.
- [o] External sessions get neither settings nor the inbox (HYPER-32 gives them no settings).
- [?] Kit gate meaning: the GUSTA installed in the project (its skills and lock file) is missing or older than the server's running GUSTA. Alternative reading: a newer GUSTA release exists for the server itself (today HYPER-21 only shows a notice).
- [o] Kit gate UX: the room opens and shows the history, the input is replaced by a card that says what is missing and has one button, Install or Update. The button runs the CLI without a model call and shows the result; on success the input returns. A turn or run already going is never stopped; the button waits for it to end.
- [o] The install or update commits only GUSTA's own files in the project and follows the project's push setting. A project with uncommitted changes in those files is not touched and the card says why.

## shape
- flow: owner opens a room → GUSTA missing or behind(card with Install | Update → CLI, no model call → result) → chat open → menu(settings | inbox)
- flow: owner → lobby Settings → theme(four) | GUSTA settings(global)
- v1: four themes, room menu, project and global settings, inbox read and confirm, kit gate in project rooms / not: owner-made themes beyond ARCH-17, bulk inbox clean-up, a home screen across projects

## views
- [o] a-sheet: the menu is a bottom sheet; settings and the inbox are tall sheets over the conversation, one scroll grouped by purpose, a choice as a button group, on/off as a switch, the inbox filtered by a button group of kinds → hyper-look-menu-and-kit-gate/a-sheet.html
- [x] b-drawer: a right drawer with an inbox summary, settings and inbox as full screens with group chips ← the top of a drawer is hard to reach with one hand and it adds a kind of screen
- [x] c-place: the menu button opens a manage screen with Inbox, Settings and Info tabs ← the header's actions stay where they are, so the header does not get lighter
- [o] lobby-settings: the lobby's Settings holds the four-theme picker and a GUSTA settings card for every project (third picture of c-place) → hyper-look-menu-and-kit-gate/c-place.html

## prototype
- -

## domains
- [o] HYPER: HYPER-15 — four themes from the site's wallpapers, the serif display face for large titles, the site's photographs outside conversations; default theme and where the choice is kept wait for the owner's word
- [o] HYPER: HYPER-43 — room menu sheet →HYPER
- [o] HYPER: HYPER-44 — GUSTA settings for a project in its room and for every project in the lobby →HYPER
- [o] HYPER: HYPER-45 — the inbox sheet with confirm, answer and change →HYPER
- [o] HYPER: HYPER-46 — a room held until the project's GUSTA is installed and current; which GUSTA is meant waits for the owner's word
- [o] HYPER: HYPER-32 — external sessions get no settings, no inbox and no install or update →HYPER

## open
- Does line 3 mean the GUSTA installed in the project, the server's own GUSTA version, or both?
- Is the default theme walnut, and is today's clay look dropped?
- Is the theme one choice for the owner on every device, or per device?
