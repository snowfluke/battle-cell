# Battle Cell: design

Six diseases are bitten into one human by one mosquito. They fight each other while the immune system hunts all of them and the
fever closes the organs one by one. 24 germs, alone or in teams; empty places are filled with bots.

## Scale

**One unit is 1.2 micrometres, everywhere in the body.** A germ is a ball 1.9 units across for the walls, about 2.6 long to
look at. Red cell 6.5 across. Capillary 8.2-9.4 (the top of the real range: inflamed vessels widen). Tissue cell 16-40.
Neutrophil 9, macrophage 16, killer T cell 6.6. The needle is 28 across.

What is *not* to scale, and is said so in the game: the large vessels and the heart (really 25,000 and 100,000 units; here a fast ride
through a tunnel), blood speed (about 30 times slower than life), and germs that are much smaller or larger than 3 um
(`GERM_TEXT.size` tells each one's real size). Items are molecules and phages, drawn a thousand times too large.

Packed cells (skin, liver) have the shape packed cells have, a truncated octahedron with rounded edges: `packNorm` in `shared/world.ts`
for the walls, `packShape` in `client/render/shaders.ts` for the picture.

## Three kinds of place

`Where` in `shared/world.ts`: in a tube, in the tissue, or inside one cell. Everything that moves has one, and things in different
places cannot touch each other.

| | Blood (tube) | Tissue | Inside a cell |
|---|---|---|---|
| Moving | the stream carries you; slow at the wall, fast in the middle | free swimming | a room |
| Good for | travel | finding cells and items, fighting | infecting, hiding, healing |
| Danger | neutrophils on patrol, medicine | macrophages, the fever | killer T cells |

Push against a wall for a moment and you squeeze through: capillaries, veins and cell membranes give way, arteries do not. In the brain
it takes 1.5 s, in the liver hardly any time.

## The body

A closed loop of blood: heart, aorta, then brain, arm (skin), liver, spleen, legs, back up the vena cava, heart, lungs. That is the
real order. Each organ hangs between the artery side and the vein side of the loop with its own arteriole, capillary mesh and venule.
Flow direction and speed are solved from pressure over that mesh, so anything that drifts gets through every organ and back into the
loop. Organs are built by `assets-src/world/<organ>.ts` and dressed by `client/render/looks/<organ>.ts`.

## A match

1. **The bite, 15 s.** One continuous zoom: a person (1.75 m), the inner forearm, the mosquito (6 mm), its needle (0.035 mm), the skin
   from inside. Can be skipped; the countdown goes on.
2. **The needle, 11 s.** It goes down through epidermis and dermis with all germs in it. Leave it when you like, with the button or
   Space; swimming does not count, or whoever tries the keys would fall out by accident. It ends in a vein, and who is still in it goes
   into the blood. Nobody can be hurt for 4 s after leaving. Attacking, or a trait that hurts someone, ends that protection.
3. **Spread.** Ride the blood to other organs. Openings pass by on the loop with a lit ring and a sign; swim into one to get off.
4. **Fever.** Organs close in pairs, with 32 s of warning: five are open, then three, then one. Players are told that they "burn", which
   says what happens to those who stay. A closed organ's vessels
   clamp shut, so the blood carries nobody into the fire. From the warning on, its vessel walls let germs in but not back out, blood
   runs 1.7 times faster there (fever widens vessels), and the view turns with the stream: whoever follows the "Way out" sign and just keeps swimming ahead gets out. The sign goes to the next spot in plain
   sight on a way that exists (`Nav.guide`), and it also leads into the safe zone of the last organ. In the blood the fever does half its damage.
   With one organ left, all blood goes there. Waves of medicine run through the great vessels, each stronger than the last.
5. **Last organ.** Its fever closes in on one spot. Last team alive wins. About four minutes in all.

**Infecting.** Be inside a cell for 3.6 s. No button. It bursts: health, progress to the next level (up to five: more damage, more health), two
items. A ring on the cell shows everyone outside that somebody is busy in it. With two sides in one cell the first one gets it, and the
others are blown out with it. The levels take 1, 2, 4, 6 and 9 cells. The screen says "Level"; players did not know what a strain is.

**Items.** Touch to take. A better weapon replaces a worse one; weapons have a few charges and then your own attack is back. Sugar heals,
membrane is armour. `takes` in `shared/items.ts` decides what is taken. What it refuses has no golden bubble and no sign for that player:
when it had, simulated beginners circled such things until somebody killed them.

**Fighting.** Hold attack. The target nearest the crosshair is marked and shots go for it (`shared/aim.ts`). Out of a fight for 5 s,
wounds close. The marker only lights when the attack will reach. A germ in its coat gets no such help: it has
to be hit straight on.

**The quiet start.** Until 20 s after the needle is empty no bot attacks a person and no immune cell hunts anyone.

**Immune system.** Attacking and infecting make you noticed (0-100). Noticed germs are searched for, hunted ones are chased through
vessel walls. Nothing immune can get into a cell, but killer T cells spot sick cells and kill them with you inside. That takes them
2.4 s, in which the infection stands still and you are told to get out, which takes about one. They come with the first organ that closes. The immune system is gentle until then. The spleen is its home: most guards, best loot.

**Dying in a team** leaves a spore. A teammate next to it for 2.4 s wakes you. In a vessel it drifts with the blood, as the teammate does.

**Watching.** The dead watch a teammate while one is left, otherwise anyone; a tap goes on to the next. When only bots are left the match is
played out at full speed.

## Telling things apart

The body is dim and muted, one family of colours per organ. Only things that matter to the game are bright. Every category has its own
colour, shape and marker; markers are drawn on top of everything at a fixed size on screen.

| Category | In the world | Marker |
|---|---|---|
| You | your germ, brightly lit, always in the middle | "You" for the first moments; signs keep off it |
| Enemy germ | hot magenta rim light, glowing eyes | name and magenta health bar |
| Teammate | cool blue rim light | name and blue bar; an arrow when far away |
| Immune cell | big, white, violet nucleus, no eyes | shield: grey calm, yellow searching, red hunting you |
| Item | same-size golden bubble with the thing in it | gold ring with a flat icon |
| Cell to infect | a pale rim on the nearest one | white ring "Infect" on the nearest one |
| Sick cell | glows lime for your team, magenta for an enemy | ring that fills, "Enemy inside" |
| Way out of the blood | a ring of light in the opening | sign with the organ's name |
| Way out of a burning organ | - | orange sign "Way out", at the vessel wall to push through |
| Edge of the last safe zone | a wall of heat | "Safe zone" for whoever is outside |

A sign at the border of the screen has an arrow that points to where the thing is. Signs there make room for each other.
Tested on AI viewers who knew nothing about the game and only saw pictures (no real people yet). Second round, two viewers, 14 pictures: you
28 of 28, enemies 38 of 38, teammates 42 of 42, immune cells 8 of 8, items 16 of 16. Both misread the direction of a sign then, because of
an arrow that pointed down at the spot. Signs in view now give a distance instead (micrometres, or seconds in the great vessels), and a third
viewer went the right way in 10 of 10 pictures.

Colours: you and healthy choices `#c4f22a` lime; enemies `#ff2e93` magenta (red would drown in blood); teammates `#39b6ff`; items `#ffc21a`; immune white with
`#6b3cff`; danger `#ff2146`. Nothing in the scenery may come near these.

A hit or a status effect never repaints a body: hits flash the outline, effects add something to it. No scenery may look like
something to pick up: no loose little balls or capsules at item size.

Never more than one line of instruction on screen. No text that only decorates.

## Controls

Swim where you look. Desktop: WASD and mouse, left button attack, right button or E trait, Shift dash, Space and C up and down, M map, Z
marks a spot for the team. Phone: left thumb swims, right thumb looks, three buttons (attack, trait, dash); dragging from the attack button
also looks; tapping an organ on the body map marks it for the team. In a vessel the view turns with the stream, but whoever has aimed at a
wall or an opening and swims there keeps that aim.

## Life of a germ

| From | To | When |
|---|---|---|
| riding | alive | leaves the needle, or the needle is empty |
| alive | spore | health 0 and a teammate is still alive |
| alive | dead | health 0 otherwise |
| spore | alive | woken by a teammate |
| spore | dead | 40 s pass, it is destroyed, or the last teammate falls |

Anything else is a bug and throws (`server/fighter.ts`).

## How it is built

- Bun, TypeScript, Three.js. No other runtime dependencies.
- `shared/` runs on both sides: the body and its walls (`world.ts`), swimming (`body.ts`), aiming, rules, items, protocol.
- `server/` is authoritative: 30 ticks a second, 15 snapshots a second, each client only gets what is within 170 units.
- `client/` predicts its own germ with the same `stepBody`, draws others a few ticks in the past.
- A room nobody is connected to stands still and closes after 20 s. Matches with only bots left share one small time budget per tick
  (`server/lobby.ts`). `MAX_MATCHES` limits how many run at once.
- The page shows the menu first and then fetches in the order things are needed: skin, film, great vessels, the other organs, sounds.
- `assets-src/world/bake.ts` writes `public/world`; Blender scripts in `assets-src/blender` write `public/models`; `assets-src/audio`
  writes `public/audio`.
- `bun scripts/fly.ts` swims through the body without a server and takes pictures.
