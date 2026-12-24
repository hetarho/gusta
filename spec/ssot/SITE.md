---
gusta-kind: ssot
gusta-parent: ARCH
gusta-first: [1, 2, 3]
---
# SITE Website
> r2 | The website is a museum at night. It tells one philosophy first and names the places to use GUSTA only where the visitor starts.

## decisions
- SITE-1 [o] The website presents one product with one philosophy, "the user is a curator", and several places to use it. It never presents the places as separate products or services. ← a visitor would have to choose a service before understanding the product
- SITE-2 [o] Every part of the page before the start room tells the philosophy only. No skill, command, installer or place to use GUSTA appears there.
  - Page order: hero → room 1 philosophy with the curating experience → room 2 see and choose → room 3 name → room 4 start.
  - The hero names no place. Its link toward installing goes to the start room.
  - The navigation's section links are the rooms, in page order.
- SITE-3 [o] The start room shows the places to use GUSTA as tabs, one place at a time. ← side by side the pictures are too small to read and the places read as separate products; one under another makes the room four screens long
  - Places in tab order: add the skills to another CLI → VS Code extension → terminal UI → hyper on the owner's server. The lightest comes first.
  - A place shows its picture, the steps to start there, its link to the install guide and its requirements.
  - The first tab is open when the room appears. On a phone the tabs sit two by two.
  - The room says once that every place works the same way: AI makes and shows, the user chooses.
- SITE-4 [o] Hyper has no room of its own. Its place says what it is and links to the server setup guide, which holds the planes, pairing, previews and accounts.
- SITE-5 [o] The two entry skills, GUSTA and Yammy, are introduced once: in the start room, under the places. ← what to ask for is the same in every place and matters only after choosing one
- SITE-6 [o] Every exhibit has one light of its own from above, and everything around it is darker. ← pictures shown at equal weight did not hold attention one by one
  - A light is steady. It comes up slowly once, when the visitor arrives or the work is hung, and never flickers, blinks or pulses.
  - Start room: the shown place's picture hangs centred and its text sits under it.
  - Room 2: each of its two exhibits has a light of its own.
  - Curating wall and finished show: one light on each hung work, as strong as the chosen music sets it →=SITE-10.
- SITE-7 [o] A place's picture is a capture of the product's own screen, rendered and captured by the session that implements it. The owner supplies none.
  - The hyper picture is its web client at a phone's size with stand-in data.
- SITE-8 [o] The Korean and English pages carry the same rooms, places and order. The start sections of README and README.ko name the same places in the same order →=ARCH-2.
- SITE-9 [o] The visitor stands in a real museum: every room is a photograph of the same large, dark building. ← drawn scenery looks cheap and breaks the feeling of being there
  - No lamp, light cone, wall or ornament is drawn with CSS or SVG. Drawn are only the slim black frame of a hung work and the still points of light on the entrance hall's ceiling, in the photograph's perspective.
  - The photographs are made by AI and show no real place or person.
- SITE-10 [o] The chosen concept dresses the whole building, not only the curating wall: the wallpaper changes the wall's material in every room and the music sets how strong the light on the hung works is.
  - Every room has one photograph per wallpaper in the same composition, so nothing moves when the wall changes. Before a choice the walls are plain clay.

## flow
- visit: hero → room 1 philosophy(curating) → room 2 see and choose → room 3 name → room 4 start(skills|VS Code|terminal|hyper) → that place's install guide

## constraints
- A capture shows no real project, account, host or address.

## chg
- r2 261224 SITE-6✎ SITE-9+ SITE-10+ One light on framed pictures only, not on the curating wall or the finished show → on every exhibit, steady and never flickering, with its strength set by the chosen music where the visitor hangs works. Rooms are photographs of one dark building. The chosen wallpaper changes the wall in every room.
- r1 261224 initial
