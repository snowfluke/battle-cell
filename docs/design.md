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

Walls give way to whoever means it: the action button gets a germ through any membrane and any vessel inside an organ, and a dash gets it out
of a cell. A dash does not get it into the blood: vessels are everywhere, and nobody wants to end up in one in the middle of a fight. Only the
great vessels hold. Nearly everyone holds "ahead" all the time, so plain swimming only leads where one wants to be: into cells and out of the
blood, never out of the cell one is infecting and never into the blood. The one exception is an organ that burns, where every vessel takes in
whoever pushes against it.

## One button

Swimming to an exact spot in three dimensions, and pushing against a wall that gives way after a while, is what people gave up on. So there is
one action button (F, or the orange one on a phone). It says what it does right now, and then the germ does it by itself while the player looks
around and shoots. `shared/act.ts` decides and steers; the game, the tests and the made-up beginners all use it.

| Where | The button | Without pressing anything |
|---|---|---|
| Needle | Leave the needle | it empties into a vein |
| Vessel of an organ | Leave the blood | out after 2.5 s, or sooner if there is no room behind the wall further on. Only for those the stream has brought there |
| Great vessels | Ride on (past the next organ) | gets off at the next organ that stays open for 45 s or more |
| Between cells | Infect this cell; Go in and fight, if an enemy is in it; Into the blood, for whoever swims up to a vessel and stays there for 0.8 s | - |
| Inside a cell | nothing, or Leave the cell while an enemy is in it or a killer T cell works on it | bursts after 3 s |
| Organ that burns | Swim to the way out | - |
| Outside the last circle | Swim to the safe zone | - |
| Near a teammate's spore | Wake them | - |

Which cell: near, and near to where the player looks, in a straight line. Where there is none (often in the lungs) the server sends a way,
spot by spot, through a vessel if need be: an air sac is walled in by them. The cell glows and carries the key. A step through a wall goes
on once it has begun, and only "back" stops it. On a longer way the player's own sideways keys win for as long as they are held, and the
button says "Stop".

People press a button twice to be sure, and they press it just as its words change. So a second press stops nothing at first, and a press in the
quarter of a second after a change still means what the button said before. One player in eleven took the sign on the cell for a direction to steer
in and left the button alone; whoever does that for 2.5 s and has never used it is told, once.

In the great vessels the germ keeps to the middle, where the stream is three times as quick as at the wall. At an opening the current pulls in
whoever wants to get off (`Space.flow`), because nobody can swim across 150 units a second. From an organ that burns into the next one takes 15 to
25 seconds, and the countdown on the screen is right to within a second, up to the end.

Picking an organ on the body map does the whole journey: into the blood, round, off, and out.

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
3. **Spread.** Ride the blood to other organs. The next stop has a lit ring and a sign, and one gets off there without doing anything.
4. **Fever.** Organs close in pairs, with 22 s of warning: five are open, then three, then one. Before that the screen says what burns next,
   but not when: a countdown that leads nowhere made players look for the way out instead of playing. The map has the time. Players are told
   that they "burn", which says what happens to those who stay. A closed organ's vessels clamp shut, so the blood carries nobody into the
   fire. From the warning on, its vessel walls let germs in but not back out, blood runs 2.2 times faster there (fever widens vessels), and
   the view turns with the stream: whoever takes the "Way out" gets out. It goes to the next spot in plain sight on a way that exists
   (`Nav.guide`), and it also leads into the safe zone of the last organ. In the blood the fever does half its damage. With one organ left,
   all blood goes there. Waves of medicine run through the great vessels, each stronger than the last.
5. **Last organ.** Its fever closes in on one spot. Last team alive wins. About four minutes in all.

**Infecting.** Be inside a cell for 3 s, a little less with every level. It bursts: health, progress to the next level (up to five: more
damage, more health), two items. A ring on the cell shows everyone outside that somebody is busy in it. With two sides in one cell nothing
grows, and whoever is left gets it. Before, a cell was a trap door: who fled into one was healed when it burst, and who followed got hurt.
The levels take 1, 3, 7, 13 and 21 cells: the first come fast, the last is for whoever keeps at it to the end. The screen says "Level";
players did not know what a strain is.

**Items.** Swim close by to take them. Weapons have a few charges, and then your own attack is back. Another weapon is only taken once two
thirds of those are gone: before, people lost full ones by swimming past something. Sugar heals, membrane is armour. `takes` in
`shared/items.ts` decides what is taken. What it refuses has no golden bubble and no sign for that player: when it had, simulated beginners
circled such things until somebody killed them.

**Fighting.** Hold attack. The target nearest the crosshair is marked and shots go for it (`shared/aim.ts`). While attack is held the view
goes with the target, at up to 4.2 radians a second, because nobody can keep a crosshair by hand on something that swims in three
dimensions. A sharp swing of the view lets go of it. Whoever holds nothing but Attack also swims after the target until it is well within
reach, into a cell as well; any key or thumb of their own ends that. With nothing marked it turns to whoever has just hurt the player, or to
the nearest germ; an arrow always points at that one. Out of a fight for 5 s, wounds close. The marker only lights when the attack will
reach. A germ in its coat gets no such help: it has to be hit straight on. An enemy who flees into a cell can be followed with the button.
White cells do not get in the way of all this: a germ is marked before any of them, shots at it pass them, and one that hides the player or
the target turns thin. Before, the largest thing in sight won the aim, and every macrophage was a shield. Who or what has just cost health
is written in the health bar, beside the number, and what gives some back shows as a green number.

**How hard it is.** A kill takes about two seconds of hits. When it took four, most targets got away: into a cell, out of reach, or healed.
For the same reason a bot that a person has just hit stays in the open and faces them, instead of slipping away with its last bit of health.
On people bots begin gently and get dangerous until the last organ closes in (`BOT_HITS.people`). Those two numbers alone set how hard a
match is. `bun run newcomer` plays clumsy made-up beginners (slow to react, half a circle a second, several degrees off, always holding
"ahead"). They kill about four others a match, and win six of seven fights and a third of the matches. When bots hit equally hard all the
time, one in five of them was out within the first minute; now it is one in thirty. Similar beginners under the rules before (1.7 times less
damage, no button, no view that follows) killed 1.6 and won 43% of their fights.

**First-time players.** Thirteen AI players who had never seen the game played one match each in the real page, five of them on a phone. It
stood still while they looked at a picture and decided what their hands do for the next second. They are no replacement for people, who have
no time to think, but they press a button twice, get lost and get bored. After each round the game was changed by what they had said. Out of
ten, 1 for very hard:

| | Rules before | Round 1, with the button | Round 2 | Round 3 | Round 4 |
|---|---|---|---|---|---|
| Players | 2 | 2 | 4 | 3 | 2 |
| Get out of the blood | 2, 3 | 8, 9 | 9, 9, 10, 9 | 9, 9 (one never got there) | nobody got there |
| Infect a cell | 2, 9 | 9, 9 | 10, 10, 10, 10 | 8, 10, 10 | 10, 10 |
| Fight and kill | 2, 3 | 4, 5 | 7, 8, 6, 7 | 3, 8, 8 | 7, 8 |
| Kills | 0, 0 | 0, 0 | 3, 5, 2, 1 | 0, 4, 5 | 2, 3 |

The one with the 3 left the button alone at first and was dead after half a minute. Since then bots begin gently and there is a hint for the
button. In round 4 somebody else played that very match. What bores them is waiting for cells to burst, from about the fifth on, and the
ride in the great vessels.

**Visitors.** In a body this size people hardly meet anybody by chance. Whoever has seen no enemy for 8 s gets a visitor (`VISIT`): a bot that
comes close and waits for them to come out of their cell. One at a time.

**The quiet start.** Until 12 s after the needle is empty no bot attacks a person and no immune cell hunts anyone.

**Immune system.** Attacking and infecting make you noticed (0-100). Noticed germs are searched for, hunted ones are chased through vessel
walls. Nothing immune can get into a cell, but killer T cells spot sick cells and kill them with you inside. That takes them 2.4 s, in which
the infection stands still and you are told to get out, which takes about one. The button never leads into a cell they are at work on. They
come with the first organ that closes. The immune system is gentle until then. The spleen is its home: most guards, best loot.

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
| What the button means | that cell glows at its rim, or rings close in on the spot in the wall | white ring with the key in it |
| Sick cell | glows lime for your team, magenta for an enemy | ring that fills, "Enemy inside" |
| Next stop in the great vessels | a ring of light in the opening | sign with the organ's name and the seconds until there |
| Way out of a burning organ | orange rings that close in on it | orange sign "Way out" |
| Edge of the last safe zone | a wall of heat | "Safe zone" for whoever is outside |

A sign at the border of the screen has an arrow that points to where the thing is. Signs there make room for each other.
Tested on AI viewers who knew nothing about the game and only saw pictures (no real people yet). Second round, two viewers, 14 pictures: you
28 of 28, enemies 38 of 38, teammates 42 of 42, immune cells 8 of 8, items 16 of 16. Both misread the direction of a sign then, because of
an arrow that pointed down at the spot. Signs in view now give a distance instead (micrometres, or seconds in the great vessels), and a third
viewer went the right way in 10 of 10 pictures.

Colours: you and healthy choices `#c4f22a` lime; enemies `#ff2e93` magenta (red would drown in blood); teammates `#39b6ff`; items `#ffc21a`;
immune white with `#6b3cff`; danger `#ff2146`. Nothing in the scenery may come near these.

A hit or a status effect never repaints a body: hits flash the outline, effects add something to it. No scenery may look like
something to pick up: no loose little balls or capsules at item size.

Never more than one line of instruction on screen. No text that only decorates.

## Controls

Swim where you look. Desktop: WASD and mouse, F for the action button, left button attack, right button or E trait, Shift dash, Space and C
up and down, M map, Z marks a spot for the team. The first key catches the mouse; the map lets it go again. Phone: left thumb swims, right
thumb looks, four buttons (attack, action, trait, dash); dragging from the attack button also looks. In a vessel the view turns with the
stream, while the germ does something by itself it turns there, and in a fight it goes with the target. On a phone the germ's own attack
fires by itself at what is marked (Settings); a found weapon never does, because nobody wants to lose its few charges without having pressed
anything. Whoever looks around themselves is left alone, and Settings has a switch for all three, which starts off where the system asks for
less motion.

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
- `shared/` runs on both sides: the body and its walls (`world.ts`), swimming (`body.ts`), the action button (`act.ts`), aiming, rules,
  items, protocol.
- `server/` is authoritative: 30 ticks a second, 15 snapshots a second, each client only gets what is within 170 units.
- `client/` predicts its own germ with the same `stepBody`, draws others a few ticks in the past.
- A room nobody is connected to stands still and closes after 20 s. Matches with only bots left share one small time budget per tick
  (`server/lobby.ts`). `MAX_MATCHES` limits how many run at once.
- The page shows the menu first and then fetches in the order things are needed: skin, film, great vessels, the other organs, sounds.
- `assets-src/world/bake.ts` writes `public/world`; Blender scripts in `assets-src/blender` write `public/models`; `assets-src/audio`
  writes `public/audio`.
- `bun scripts/fly.ts` swims through the body without a server and takes pictures.
