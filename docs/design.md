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
| Needle | Jump out | it empties into a vein |
| Vessel of an organ | Get out | out after 2.5 s, or sooner if there is no room behind the wall further on. Only for those the stream has brought there |
| Great vessels | Skip lungs, skip liver ... | gets off at the next organ that stays open for 45 s or more |
| Between cells | Infect. Go in, if an enemy is in that cell. Hide, for whoever is hunted. Into blood, for whoever swims up to a vessel and stays there for 0.8 s | - |
| Inside a cell | nothing, or Get out while an enemy is in it or a killer T cell works on it | bursts after 3 s |
| Organ that burns | Way out | - |
| Outside the last circle | To safety | - |
| Near a teammate's spore | Wake | - |

Which cell: near, and near to where the player looks, in a straight line. Where there is none (often in the lungs) the server sends a way,
spot by spot, through a vessel if need be: an air sac is walled in by them. The cell glows. A step through a wall goes
on once it has begun, and only "back" stops it. On a longer way the player's own sideways keys win for as long as they are held, and the
button says "Stop".

People press a button twice to be sure, and they press it just as its words change. So a second press stops nothing at first, and a press in the
quarter of a second after a change still means what the button said before.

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
   into the blood. Nobody can be hurt for 4 s after leaving (a bubble shows it). Attacking, or a trait that hurts someone, ends that protection.
3. **Spread.** Ride the blood to other organs. The next stop has a lit ring and a sign, and one gets off there without doing anything.
4. **Fever.** Organs close in pairs, with 22 s of warning: five are open, then three, then one. Only whoever is in such an organ gets the
   countdown and "Get out"; for everybody else it burns on the small body in the corner. A closed organ's vessels clamp shut, so the blood carries nobody into the
   fire. From the warning on, its vessel walls let germs in but not back out, blood runs 2.2 times faster there (fever widens vessels), and
   the view turns with the stream: whoever takes the "Way out" gets out. It goes to the next spot in plain sight on a way that exists
   (`Nav.guide`), and it also leads into the safe zone of the last organ. In the blood the fever does half its damage. With one organ left,
   all blood goes there. Waves of medicine run through the great vessels, each stronger than the last.
5. **Last organ.** Its fever closes in on one spot. Last team alive wins. About four minutes in all.

**Infecting.** Be inside a cell for 3 s, a little less with every level. It bursts: health, progress to the next level (up to five: more
damage, more health), two items. The cell glows in the colour of whoever is busy in it. With two sides in one cell nothing
grows, and whoever is left gets it. Before, a cell was a trap door: who fled into one was healed when it burst, and who followed got hurt.
The levels take 1, 3, 7, 13 and 21 cells: the first come fast, the last is for whoever keeps at it to the end. Everybody begins at level 1 of 6.

**Items.** Swim close by to take them. Weapons have a few charges, and then your own attack is back. Another weapon is only taken once two
thirds of those are gone: before, people lost full ones by swimming past something. Sugar heals, membrane is armour. `takes` in
`shared/items.ts` decides what is taken. What it refuses has no golden bubble for that player: when it had, simulated beginners
circled such things until somebody killed them.

**Fighting.** Hold attack. The target nearest the crosshair is marked and shots go for it (`shared/aim.ts`). While attack is held the view
goes with the target, at up to 4.2 radians a second, because nobody can keep a crosshair by hand on something that swims in three
dimensions. A sharp swing of the view lets go of it. Whoever holds nothing but Attack also swims after the target until it is well within
reach, into a cell as well; any key or thumb of their own ends that. With nothing marked it turns to whoever has just hurt the player, or to
the nearest germ. Out of a fight for 5 s, wounds close. The marker only lights when the attack will
reach. A germ in its coat gets no such help: it has to be hit straight on. An enemy who flees into a cell can be followed with the button.
White cells do not get in the way of all this: a germ is marked before any of them, shots at it pass them, and one that hides the player or
the target turns thin. Before, the largest thing in sight won the aim, and every macrophage was a shield. There are no numbers of damage: the
target flashes, and the piece it has lost stays white in its bar for a moment before it falls off.

**How hard it is.** A kill takes about two seconds of hits. When it took four, most targets got away: into a cell, out of reach, or healed.
For the same reason a bot that a person has just hit stays in the open and faces them, instead of slipping away with its last bit of health.
On people bots begin gently and get dangerous until the last organ closes in (`BOT_HITS.people`). Those two numbers alone set how hard a
match is, and the way from the first to the last is slow at first. `bun run newcomer` plays clumsy made-up beginners (slow to react, half a circle
a second, several degrees off, always holding "ahead"). They kill three or four others a match, and win four of five fights and four of ten
matches. When bots hit equally hard all the time, one in five of them was out within the first minute; now it is one in fifty.

**Duels.** Only one bot at a time goes for the same person while five organs are open, two with three open, three in the last one (`BOT_CROWD`).
Whoever that person has hit may always hit back. An AI player lost 85 health within one second to three of them, and all three players of that
round said they did not know where to look in a fight.

**First-time players.** Twenty-one AI players who had never seen the game played one match each in the real page, ten of them on a phone. It
stood still while they looked at a picture and decided what their hands do for the next second. They are no replacement for people, who have
no time to think, but they press a button twice, get lost and get bored. After each round the game was changed by what they had said. Out of
ten, 1 for very hard:

| | Rules before | Round 1, with the button | Round 2 | Round 3 | Round 4 | Round 5, screen cut down | Round 6 | Round 7 |
|---|---|---|---|---|---|---|---|---|
| Players | 2 | 2 | 4 | 3 | 2 | 3 | 3 | 2 |
| Get out of the blood | 2, 3 | 8, 9 | 9, 9, 10, 9 | 9, 9 | - | 9, 6 | 6, 8, 8 | 7, 6 |
| Infect a cell | 2, 9 | 9, 9 | 10, 10, 10, 10 | 8, 10, 10 | 10, 10 | 9, 9, 10 | 9, 10, 9 | 10, 10 |
| Fight and kill | 2, 3 | 4, 5 | 7, 8, 6, 7 | 3, 8, 8 | 7, 8 | 3, 7, 6 | 7, 8, 8 | 7, 7 |
| Kills | 0, 0 | 0, 0 | 3, 5, 2, 1 | 0, 4, 5 | 2, 3 | nobody could tell | 2, 2, 6 | 3, 1 |
| Calm screen | | | | | | 5, 6, 5 | 5, 7, 5 | 7, 6 |
| A game, not a website | | | | | | 8, 8, 8 | 8, 8, 8 | 8, 8 |

Round 5 showed that cutting can go too far: nobody saw that they had killed somebody, what an item does, what the white cells are, or where the
enemies went. In rounds 5 to 7 all eight hid in a cell when they were hunted. What bores them is the same as before: waiting for cells to burst,
from about the fifth on, the ride in the great vessels, and looking for the last few enemies. The small changes after round 7 were not replayed.

**Visitors.** In a body this size people hardly meet anybody by chance. Whoever has seen no enemy for 8 s gets a visitor (`VISIT`): a bot that
comes close and waits for them to come out of their cell. One at a time.

**The quiet start.** Until 12 s after the needle is empty no bot attacks a person and no immune cell hunts anyone.

**Immune system.** It lets a germ be that keeps quiet. Attacking, wounding, killing, using a trait and bursting cells make noise (`NOISE`, 0 to 100).

| | Begins | Is over | What the white cells do |
|---|---|---|---|
| Hidden | - | - | nothing, unless one is bumped into or hurt |
| Noticed | at 25 | below 8 | those near look for the germ |
| Hunted | at 60 | below 30 | every one in the organ comes, through vessel walls too |

Noise dies down after 2.5 s without any, slowly in the open and seven times as fast in a cell or in the great vessels; nobody is found there. So
whoever only infects stays hidden, a fight gets a germ noticed, a kill or two in a row get it hunted, and one cell washes all of it off. Begin and
end lie apart because with one number for both the state came and went every two seconds, a third of the time in all, and nobody took notice.
Simulated beginners are noticed for 11% of a match and hunted for 6%, once every two minutes for five seconds. White cells do about a tenth of all
killing.

Killer T cells spot sick cells and kill them with you inside. That takes them 2.4 s, in which the infection stands still and you are told to get
out, which takes about one. The button never leads into a cell they are at work on. They come with the first organ that closes. Until 12 s after
the needle is empty nobody immune hunts at all. The spleen is their home: most guards, best loot.

**Dying in a team** leaves a spore. A teammate next to it for 2.4 s wakes you. In a vessel it drifts with the blood, as the teammate does.

**Watching.** The dead watch a teammate while one is left, otherwise anyone; a tap goes on to the next. When only bots are left the match is
played out at full speed.

## The screen

This is a game and not a website: no panels, no cards, no fields, no lists. A player said "there's so much going on that I'm getting overwhelmed",
and the counting gave them right. What a player sees in a normal moment (and in the busiest tenth), measured in the real page:

| | Words | Things drawn by the page | New texts in 10 s |
|---|---|---|---|
| Before, computer | 35 (51) | 15 (17) | 23 |
| Now, computer | 3 (8) | 3 (3) | 5 |
| Before, phone | 35 to 37 (41 to 42) | 16 (16) | 18 to 21 |
| Now, phone | 5 to 6 (11) | 4 to 5 (5) | 6 to 7 |

- **What lasts is on the germ.** Everybody carries the same tag, a level in a circle and a bar of health. The player always has it, others only
  while they are being fought. The ring round the level fills up to the next one.
- **What happens is in the world.** A cell that is being infected glows in the colour of who does it.
- **The own tag hangs under the germ,** because whoever it fights is nearly always above it on the screen, with a tag of their own.
- **One voice.** One line of text in the upper middle, never two (`Hud.say`). The higher kind wins, and the lower one is dropped, not kept for
  later: out, it burns, kill, hunted, noticed, level, lesson, news, place. Only what the immune system thinks waits for a kill to be told, because
  one leads to the other. Large words shrink after a second, or they would hide the fight they are about.
- **One thing to press.** The button says one or two words. Trait and Dash come once the first cell has burst. A name stays under a thing until
  its owner has used it once.
- **Lessons** (`client/coach.ts`) are one short line each, once, and only while nothing else is being said: what to press, what the trait does, what
  the first item of each kind is. The first white cell of each kind says itself what it is. Cutting these as well was one cut too many: all three
  players of that round asked for them.
- **Nobody in sight** for two and a half seconds, and a small magenta arrow points at the nearest enemy.
- Everything else is on the body map (M, or a tap on the small body), with the settings.

**Hidden, noticed, hunted** differ in light, motion and sound, so nobody has to read them. Hidden: nothing. Noticed: a yellow light goes round the
border. Hunted: for a third of a second it is dark but for the own germ and the music stops; then the body is cold and grey, a dark red border
beats, and the button turns red and says "Hide". For a while antibodies stuck to the germ as well, as they do in a real body. They went out again:
"Antibody" is also a weapon, and none of three players could tell the Y shapes in four colours apart. Where it burns, that counts and not
the hunt: one order at a time, one border at a time.

**Start screen, lobby and results** are one place, a vein, with real germs in it (`client/stage.ts`). The style sheet says where each stands:
every germ is drawn exactly where an element of the page is, so nothing can cover anything else, and each can be pressed, reached with the keyboard
and read aloud. In the lobby others swim in, teams float in bubbles, and a free place is a ring with a plus.

Everything that can be pressed is a round cell, everything that is said stands free with a thick outline.

The scenery was calmed down as well. `restless` measures how much neighbouring parts of the picture differ, at nine fixed places: 2.0 before, 0.6
now. In the same pictures the own germ stands out from what is around it half as much again as before.

## Telling things apart

The body is dim and muted, one family of colours per organ: if it is saturated, it matters. Every category has its own colour and shape.

| Category | In the world | Sign |
|---|---|---|
| You | your germ with a lime rim, always in the middle | level and health above it; "You" for the first moments |
| Enemy germ | hot magenta rim light, glowing eyes | name, level and health while you fight it |
| Teammate | cool blue rim light | name; health when hurt; an arrow when far away |
| White cell | big, white, violet nucleus, no eyes | "?" when it looks for you, "!" when it comes; an arrow to the nearest one out of view |
| Item | golden bubble with the thing in it | none |
| What the button means | that cell glows at its rim, or rings close in on the spot in the wall | none |
| Sick cell | glows lime for your team, magenta for an enemy | none |
| Next stop in the great vessels | a ring of light in the opening | the organ's name |
| Edge of the last safe zone | a wall of heat | none |

Colours: you `#c4f22a` lime; enemies `#ff2e93` magenta (red would drown in blood); teammates `#39b6ff`; items `#ffc21a`; immune white with
`#6b3cff`; orange `#ff8a3d` is what to press, and what burns; danger `#ff2146`. Nothing in the scenery may come near these.

A hit or a status effect never repaints a body: hits flash the outline, effects add something to it. No scenery may look like
something to pick up: no loose little balls or capsules at item size.

## Controls

Swim where you look. In menus Enter presses the large button. Desktop: WASD and mouse, F for the action button, left button attack, right button or E trait, Shift dash, Space and C
up and down, M map, Z marks a spot for the team. The first key catches the mouse; the map lets it go again. Phone: left thumb swims, right
thumb looks (the stick is only there while it is used), four buttons (attack, action, trait, dash); dragging from the attack button also looks. In a vessel the view turns with the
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
