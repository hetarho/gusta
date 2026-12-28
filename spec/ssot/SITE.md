---
gusta-kind: ssot
gusta-parent: ARCH
gusta-first: [1, 2, 3]
---
# SITE Website
> r8 | The website is a museum at night. It tells one philosophy first and names the places to use GUSTA only where the visitor starts.

## decisions
- SITE-1 [o] The website presents one product with one philosophy, "the user is a curator", and several places to use it. It never presents the places as separate products or services. ← a visitor would have to choose a service before understanding the product
  - The product has one name, GUSTA. A place is named by where the owner talks, never by a product name of its own →=ARCH-42.
- SITE-2 [o] Every part of the page before the start room tells the philosophy only. No skill, command, installer or place to use GUSTA appears there.
  - Page order: hero → room 1 philosophy with the curating experience → room 2 see and choose → room 3 name → room 4 start.
  - The hero names no place. Its link toward installing goes to the start room.
  - The navigation's section links are the rooms, in page order.
- SITE-3 [o] The start room shows the main places to use GUSTA as tabs, one place at a time. ← side by side the pictures are too small to read and the places read as separate products; one under another makes the room several screens long
  - The main places in tab order, cut by where the owner talks. The lightest comes first.
    | place | label | what it is |
    |---|---|---|
    | agent | GUSTA in your agent | the skills in Claude Code, Codex and the other supported tools |
    | browser | GUSTA in your browser | the same screen on the owner's own computer |
    | vps | GUSTA on your VPS | always on, used from a phone |
  - The browser place is listed only once that mode exists. Until then the tabs are agent and vps.
  - One secondary line under the tabs names "GUSTA for VS Code" with its link to the install guide. It is no tab and has no picture.
  - The terminal chat is no place. The start room keeps one link to its guide.
  - A place shows its picture, the steps to start there, its link to the install guide and its requirements. A place whose picture is held back →=SITE-13 shows the rest without one.
  - The first tab is open when the room appears. On a phone the tabs sit two by two.
  - Once the tabs have scrolled away, one number for each tab floats small under the navigation until the places end. Choosing one opens that place without scrolling back up. ← the picture fills a screen and its text is a screen below the tabs
  - The room says once that every place works the same way: AI makes and shows, the user chooses.
- SITE-4 [o] No place has a room of its own. The vps place says what it is and links to the VPS setup guide, which holds the planes, pairing, previews and accounts.
  - Its text says the machine it needs: a Linux machine with systemd, a home machine included.
- SITE-5 [o] The two entry skills, GUSTA and Yammy, are introduced once: in the start room, under the places. ← what to ask for is the same in every place and matters only after choosing one
- SITE-6 [o] Every exhibit has one light of its own from above, and everything around it is darker. ← pictures shown at equal weight did not hold attention one by one
  - A light changes only slowly. It comes up once, when the visitor arrives or the work is hung, and in room 2 it follows the choice. It never flickers, blinks or pulses.
  - Start room: the shown place's picture hangs centred and its text sits under it.
  - Room 2: one light on each sketch →~SITE-11. The chosen one keeps its light and it goes down over the other four.
  - Curating wall and finished show: one light on each hung work.
  - In room 2, on the curating wall and in the finished show the chosen music sets how strong the lights are →=SITE-10.
- SITE-7 [o] A place's picture is a capture of the product's own screen, rendered and captured by the session that implements it. The owner supplies none.
  - The vps place's picture is the web client at a phone's size with stand-in data.
- SITE-8 [o] The Korean and English pages carry the same rooms, places, labels and order. The start sections of README and README.ko name the same places with the same labels in the same order, the secondary line included →=ARCH-2.
  - A label keeps the place word in both languages: agent, browser, VPS, VS Code.
- SITE-9 [o] The visitor stands in a real museum: every room is a photograph of the same large, dark building. ← drawn scenery looks cheap and breaks the feeling of being there
  - No lamp, light cone, wall or ornament is drawn with CSS or SVG. Drawn are only the slim black frame of a hung work and the still points of light on the entrance hall's ceiling, in the photograph's perspective.
  - The photographs are made by AI and show no real place or person.
  - The way out on the last screen opens onto a wide, quiet landscape at first light. No single tree or object stands in it. ← one object behind the door looks artificial
- SITE-10 [o] The chosen concept dresses the whole building, not only the curating wall: the wallpaper changes the wall's material in every room and the music sets how strong the light on the hung works is.
  - Every room has one photograph per wallpaper in the same composition, so nothing moves when the wall changes. Before a choice the walls are plain clay.
  - The page takes clicks while the walls change. Another wallpaper can be chosen before the change has finished.
- SITE-11 [o] Room 2 lets the visitor choose the way GUSTA works: several sketches come first, then the chosen one is brought close to the finished work. ← the visitor learns the order of the work by doing it
  - One landscape hangs as five pencil drawings side by side, each in its own composition. Nothing is chosen at first.
  - The chosen drawing is painted in place into the finished work: thin colours with the pencil still showing, then the paint. The painting keeps the drawing's composition and gets a gilt frame when it is finished.
  - The other four stay sketches beside it, and the page says so. Any of them can be chosen at any time.
  - Wireframes, screens and mockups are never exhibits. ← on a museum wall they look cheap and show a tool instead of the act of choosing
  - What GUSTA makes at the same two steps, wireframes and then a working prototype, is said only in words under the wall.
  - On a phone all five are in view at once, and the chosen one hangs above the other four.
- SITE-12 [o] No person stands in any room, exhibit or sharing picture. ← a figure placed in the scene looks artificial and draws the eye away from the works
- SITE-13 [o] The word Hyper appears nowhere on the website or in the README as the name of a product, a place or a tab.
  - No picture that shows the old product name is published. The vps place hangs no picture until a capture without that name exists →~SITE-7.

## flow
- visit: hero → room 1 philosophy(curating) → room 2 see and choose → room 3 name → room 4 start(agent|browser once it exists|vps) → that place's install guide

## constraints
- A capture shows no real project, account, host or address.

## chg
- r8 261228 SITE-3✎ Every place shows its picture → a place whose picture SITE-13 holds back shows the rest without one.
- r7 261228 SITE-13✎ The vps place kept its picture, which shows the old product name → no picture with the old name is published, and the vps place hangs none until a capture without it exists.
- r6 261228 SITE-1✎ SITE-3✎ SITE-4✎ SITE-7✎ SITE-8✎ SITE-13+ Four tabs skills → VS Code → terminal → hyper with the numbers 1 to 4 → the main places agent → browser (once it exists) → vps under the labels "GUSTA in your agent", "GUSTA in your browser" and "GUSTA on your VPS", one secondary line "GUSTA for VS Code" and the terminal chat as a link only, one number for each tab. Hyper as a place with its picture → the vps place, a Linux machine with systemd. Places named freely → one brand and no product name of a place.
- r5 261224 SITE-6✎ SITE-11✎ Room 2: two exhibits of one work made three times → five pencil drawings of one landscape, and the chosen one is painted into the finished work. The chosen music sets the lights of room 2 too.
- r4 261224 SITE-3✎ SITE-9✎ SITE-10✎ Places open only from the tabs → also from small floating numbers once the tabs have scrolled away. The way out opens onto a wide landscape without a single tree. The page takes clicks while the walls change.
- r3 261224 SITE-6✎ SITE-11+ SITE-12+ Room 2: one light on each exhibit → one light on each work, kept by the chosen one. Room 2 shows works of art to choose from instead of wireframes and prototypes. No person stands in the museum.
- r2 261224 SITE-6✎ SITE-9+ SITE-10+ One light on framed pictures only, not on the curating wall or the finished show → on every exhibit, steady and never flickering, with its strength set by the chosen music where the visitor hangs works. Rooms are photographs of one dark building. The chosen wallpaper changes the wall in every room.
- r1 261224 initial
