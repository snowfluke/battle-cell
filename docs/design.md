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
| Danger | neutrophils on patrol | macrophages, the fever | killer T cells |

Walls give way to whoever means it: the action button gets a germ through any membrane and any vessel inside an organ, and a dash gets it out
of a cell. A dash does not get it into the blood: vessels are everywhere, and nobody wants to end up in one in the middle of a fight. Only the
great vessels hold. Nearly everyone holds "ahead" all the time, so plain swimming only leads where one wants to be: into cells and out of the
blood, never out of the cell one is infecting and never into the blood. The one exception is an organ that burns, where every vessel takes in
whoever pushes against it.

## One colour, one meaning

A player said: "I can't even differentiate whether the immune system is attacking me or another player, whether the cell can be infected or not."
They were right. Every hit had the same red arc, a white cell's hit threw the enemy's pink sparks, two thirds of all damage came from weapons that look
like the body's defence, the fever was nowhere in the picture, and 1,523 of 2,210 cells could not be infected and did not show it. Since then:

| Colour | Means | Nothing else may use it |
|---|---|---|
| Lime `#c4f22a` | you, and what you can do | the action button, a cell to infect, the way out |
| Pink `#ff2e93` | enemy germs, and all they throw | their hit is claws |
| Blue `#39b6ff` | your team | |
| Icy white `#f4fbff` | the immune system | its hit is splinters of ice; hunted, the picture freezes |
| Orange `#ff7a1a` | the fever | its hit is waves from below; where it burns the picture is on fire |
| Gold `#ffc21a` | things to take | |
| Sea green, calm | a cell one can go into. Only the one the button means is lime, or hundreds would be | |

It holds for bodies, projectiles, sparks, signs, borders and the piece that falls off the player's own bar of health, which also shows for a moment the sign
of whoever took it. Only the large button of the menus is orange as well, where nothing can burn.

## One button

Swimming to an exact spot in three dimensions, and pushing against a wall that gives way after a while, is what people gave up on. So there is
one action button (F, or the lime one on a phone). It says what it does right now, and then the germ does it by itself while the player looks
around and shoots. `shared/act.ts` decides and steers; the game, the tests and the made-up beginners all use it.

**Pressing it must always do the good thing.** For a while it said "Skip skin", "Skip brain" in the great vessels, the reverse of what it did anywhere
else, and people press a lit button without reading it: 48 of 50 simulated rides ended in an organ that had just been skipped. It has seven words now, and
while the germ does it the button says so (Going in, Hiding, Getting out, Escaping). It used to fade instead, which looked switched off, and people pressed again.

| Where | The button | Without pressing anything |
|---|---|---|
| Needle | Jump out | it empties into a vein |
| Vessels of an organ | Get out | out by itself, as soon as there is room behind the wall |
| Great vessels | Faster: 1.8 times as fast to the next stop. Nobody can get out on the spot there, so the button does not say so | off at the next organ that will stay open for 38 s after one gets there, and out of its vessels |
| Between cells | Infect. Hide, for whoever is hunted or nearly dead: then never into a cell with an enemy in it | - |
| Inside a cell | nothing, or Get out while an enemy is in it or a killer T cell works on it | bursts after 3 s |
| Organ that burns, or outside the last circle | Escape | - |
| Near a teammate's spore | Wake | - |

So the blood has one rule: it carries you, and you get out. From 150 places in it, everybody got out at the organ the screen had named: nine in ten
within 16.5 s without a single press and within 13 s pressing, the slowest after 20 s. The screen says "To the lungs 6 s". Nobody is ever
put back into the blood by the button except to get out of a fire. Whoever wants to go somewhere picks it on the body map.

Which cell: the one under the crosshair. Else the one nearest to it on the screen, else the nearest. It gets a lime edge that breathes, before one presses.
Where there is none (often in the lungs) the server sends a way, spot by spot, through a vessel if need be: an air sac is walled in by them. A step through a
wall goes on once it has begun, and only "back" stops it. On a longer way the player's own sideways keys win for as long as they are held.

People press a button twice to be sure, and they press it just as its words change. So a second press never stops anything, a press in the quarter of a second after a change still means what the button said before, and one that comes up to
0.6 s too early counts as soon as there is something to press (but for "Get out": nobody pressed that). On a poor line the server may take back a step that the page
has already shown; the germ then takes it again.

Whoever just swims against a cell gets in after 0.9 s. It was 0.2, and people found themselves in a cell in the middle of a fight.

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
3. **Spread.** Ride the blood to other organs. The next stop has a lime ring and a sign, and one gets off there without doing anything.
4. **Fever.** Organs close in pairs, with 22 s of warning: five are open, then three, then one. Only whoever is in such an organ gets the
   countdown and "Escape"; for everybody else it burns on the small body in the corner. A closed organ's vessels clamp shut, so the blood carries nobody into the
   fire. From the warning on, its vessel walls let germs in but not back out, blood runs 2.2 times faster there (fever widens vessels), and
   the view turns with the stream: whoever takes the "Escape" gets out. It goes to the next spot in plain sight on a way that exists
   (`Nav.guide`), and it also leads into the safe zone of the last organ. In the blood the fever does half its damage. With one organ left,
   all blood goes there. There was medicine in the great vessels as well. It went out: one more danger nobody could tell from the others.
5. **Last organ.** Its fever closes in on one spot. Last team alive wins. About four minutes in all.

**Which cells.** Every cell that is large enough to be a room is one, if a germ can get to it from the open. The recipes say which are large
enough, the bake shuts the rest (the upper layers of the skin, cells sunk deep in the walls of the liver), and `Nav` puts a spot of its own
before a cell that the scattered spots would miss. The picture has to say the same: before, two in three cells could not be entered and
looked like the others.

**Infecting.** Be inside a cell for 3 s, a little less with every level. It bursts: health, progress to the next level (up to five: more
damage, more health), two items. The cell glows in the colour of whoever is busy in it. With two sides in one cell nothing
grows, and whoever is left gets it. Before, a cell was a trap door: who fled into one was healed when it burst, and who followed got hurt.
The levels take 1, 3, 7, 13 and 21 cells: the first come fast, the last is for whoever keeps at it to the end. Everybody begins at level 1 of 6.

**Items.** Swim close by to take them. Weapons have a few charges, and then your own attack is back. Another weapon is only taken once two
thirds of those are gone: before, people lost full ones by swimming past something. Sugar heals, membrane is armour. `takes` in
`shared/items.ts` decides what is taken. What it refuses has no golden bubble for that player: when it had, simulated beginners
circled such things until somebody killed them.

**Fighting.** There is always a crosshair. Click, and the germ goes for whoever is marked: it swims there, round whatever is in between and into a cell as
well, keeps its distance, and fights until one of the two is dead, or until it has seen nothing of the other for 8 s. Holding the button does the same for as
long as it is held. A sharp swing of the view, or the action button, lets go (`shared/fight.ts`). The view goes with the target, at up to 4.2 radians a second, because nobody can keep a crosshair
by hand on something that swims in three dimensions. A click never does nothing while there is somebody within 58 units: with nobody under
the crosshair it goes for whoever has just hurt the player, else for the one nearest to the crosshair on the screen, else for the nearest one.

**What is marked is what gets hit.** The page tells the server whom it has marked, and the server takes that if it can be hit at all. Before, it worked out
for itself who was meant, and it measured the angle from the germ, while the player looks from behind and above it. So within 7 units an attack
at somebody in the middle of the picture counted one time in five, and the view, which followed the target, moved it to exactly that dead spot. That was the
main reason why people killed nobody. `pickTarget` in `shared/aim.ts` measures from the lens, and a test holds the enemy in the middle of the picture for every
germ, distance and side.

**Enemies show through things.** In a body this full of cells one was near for half of the time and in sight for a thirtieth. Within 58 units their shape glows
through whatever is in between. Beyond, or behind the player, an arrow on a ring round the crosshair points at the nearest one: that is where people look, and
at the border of the screen nobody saw it. While the germ waits in a cell the view turns to the nearest enemy by itself, unless a hand is on the mouse. In its
coat the malaria germ shows none of this.

White cells do not get in the way: a germ in plain sight is marked before any of them, shots at it pass them, and one that hides the player or the target turns thin. Out of
a fight for 5 s, wounds close. There are no numbers of damage: the target flashes, and the piece it has lost stays white in its bar for a moment before
it falls off.

**Who was that?** Whoever hurts the player is named for three seconds, with an arrow if they are not on the screen: a germ by its name in pink, "White cell" in
icy white. The border flashes in the same colour and shape, and so does the piece that falls off the own bar. Each of the three has its own pitch as well. The last
line of a match names who really did it: it used to name the germ that had hit last ("Pox Populi got you") when a white cell had, because that germ gets the credit.

**Nearly dead,** below 35% health (`LOW`), the picture gets dark from the border inwards and beats, the bar grows and blinks, the heart races and the button says
"Hide". Two of three players of a round had died in a picture as calm as ever. Dark has no colour, because each colour is somebody. Armour is a white bar of its own
above the health: as a stripe inside it, it was taken for a shine, for damage and for health.

**How hard it is.** A kill takes about two seconds of hits. When it took four, most targets got away: into a cell, out of reach, or healed.
For the same reason a bot that a person has just hit stays in the open and faces them, instead of slipping away with its last bit of health.
On people bots begin gently and get dangerous until the last organ closes in (`BOT_HITS.people`), and on somebody who has not killed anybody yet they hit a
third as hard: nobody should be out before their first kill.

`bun run newcomer` plays made-up beginners. They are clumsy on purpose: a third of a second to a second and a half to react, up to 15 degrees off, turning as slowly as
70 degrees a second, half of them clicking instead of holding, pressing the button late and in the middle of a fight. **Three times this script said the game was easy
while its owner had not killed anybody:** because it aimed well, because it aimed from the germ and not from the lens, and because it saw every enemy at once and
never pressed the wrong thing. What a simulation leaves out because "nobody would do that" is where the game is broken.

| Made-up beginners, 48 matches each | Kills | Nobody killed | Fights won | First kill | Out within a minute |
|---|---|---|---|---|---|
| The clumsiest, rules before | 0.13 | 88% | | | |
| The clumsiest, now | 3.2 | 2% | 90% | 24 s | 10% |
| All of them, now | 4.1 | 4% | 90% | 32 s | 4% |
| All of them on a phone, now | 3.8 | 2% | 88% | 32 s | 8% |

Of what they lose, 84% goes to germs, 10% to the fever and 6% to white cells. They are hunted four times a match, for four seconds each.

**Nobody dies in one volley.** What bots and white cells together take from a person counts in full up to 26 health at once and 12 a second, at the end of a match 60
and 28; what comes on top counts a third (`MERCY`). "I went from a full bar to dead with nothing I could react to", said two of six players. People among themselves know
no such mercy.

**Duels.** Only one bot at a time goes for the same person while five organs are open, two with three open, three in the last one (`BOT_CROWD`).
What a bot throws at somebody else goes past people (`Match.spares`): a seventh of the damage in the first minute came like that, out of nowhere. Whoever that
person has just hit may always hit back. An AI player lost 85 health within one second to three of them, and all three players of that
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
from about the fifth on, the ride in the great vessels, and looking for the last few enemies.

**Two more rounds, against the clock.** The owner of the game played it after round 7 and had not killed anybody. The players of those rounds had time to think and a made-up
mouse, and so nobody had noticed that attacks up close missed. In rounds 8 and 9 what they decide begins 0.6 s late, their old keys go on until then, and mouse and
fingers are the real ones of the browser. Two on a computer and one on a phone each time:

| | Round 8 | Round 9 |
|---|---|---|
| Kills | 3, 5, 2 | 4, 2, 8 |
| Crosshair | 7, 7, 5 | 7, 8, 6 |
| Get out of the blood | -, 6, - | -, -, 7 |
| Infect a cell | 5, 8, 6 | 7, 8, 9 |
| Fight and kill | 7, 6, 6 | 7, 5, 7 |
| Knowing who hurts me | 6, 3, 6 | 4, 4, 8 |
| Knowing the dangers | 5, 7, 6 | 5, 6, 6 |
| Telling cells apart | 3, 5, 3 | 6, 5, 7 |
| Calm screen | 5, 6, 4 | 5, 6, 7 |
| Fun | 6, 7, 6 | 7, 6, 7 |

What they found was fixed after each round: an end screen that a hammering thumb tapped away, the wrong killer's name, white cells that bit right after "They have lost
you", half a bar gone in one volley, "Infect" that gave up half way in the lungs, an armour stripe that looked like health. A claim is worth checking against the recording first:
one in three had another cause than the player thought. The changes after round 9 were not replayed.

**Visitors.** In a body this size people hardly meet anybody by chance: whoever left the needle at once and only infected cells met nobody for a minute, and
had nobody to kill. Whoever has had no enemy within 45 units for 3 s gets a visitor (`VISIT`): the nearest bot that has nothing better to do comes close and
waits for them to come out of their cell. One at a time. That starts in the quiet phase, in which it does not hit back.

**The quiet start.** Until 12 s after the needle is empty no bot attacks a person and no immune cell hunts anyone.

**Immune system.** It has one rule: **kill somebody, and it hunts you.** For 14 seconds every white cell of the organ comes, through vessel walls too. The screen
says "Hunted" with the seconds left and "Hide in a cell", where they run nine times as fast; nobody is found there, nor in the great vessels. Otherwise white
cells let a germ be, unless it bumps into one, and the one it has hurt on purpose. When the hunt ends it ends: for 6 s they do not even mind being bumped into. Before,
they waited outside the cell and bit whoever came out of it, right after "They have lost you", in eleven of eleven tries, because the burst had hurt them. Another kill
begins a new hunt. There used to be a noise from 0 to 100 with three states, and a player "couldn't tell what is happening": the
states came and went without anything one had done just then. Among bots white cells do about a fifth of all killing.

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
  later. Large words shrink after a second, or they would hide the fight they are about.
- **What lasts has a banner,** in the same place and only one: the fever ("Skin burns in 18 s"), the hunt ("Hunted 12 s. White cells are coming. Hide in a cell"), the ride ("To the
  lungs 6 s"). Without the "s" one player took the number for that of the hunters. It has the colour of its cause and counts down, and it stays until it is over. Before, such things were said once per browser and never again.

- **One thing to press.** The button says one or two words. Trait and Dash come once the first cell has burst. A name stays under a thing until
  its owner has used it once. In a fight the action button goes quiet, so that only one thing calls.
- **Lessons** (`client/coach.ts`) are one short line each, once, and only while nothing else is being said: what to press, what the trait does, what
  the first item of each kind is. The first white cell of each kind says itself what it is. Cutting these as well was one cut too many: all three
  players of that round asked for them.
- Everything else is on the body map (M, or a tap on the small body), with the settings.

**Hidden and hunted** differ in light, shape and sound, so nobody has to read them. Hidden: nothing. Hunted: for a third of a second it is dark
but for the own germ and the music stops; then the body is cold, pale and blue with rime on it, ferns of ice grow in from the border and stand,
and the button turns red and says "Hide". No red or yellow in the picture: red read as being hit. For a while antibodies stuck to the germ as well, as they do in a real body. They went out again:
an antibody was then also a weapon, and none of three players could tell the Y shapes in four colours apart. Where it burns, that counts and not
the hunt: one order at a time, one border at a time.

**Fire is the fever and nothing else** (`uHeat`, `feverHeat` in `shared/fever.ts`). Before, no part of the 3D picture showed it. In an organ that
will burn, the haze warms, light comes from below and sparks rise, more as the time runs out, and the lower border glows. Where it burns the whole
organ is orange and red-orange, flames climb over everything and along the border. Germs, white cells and things to take keep their own colours, so
one can still fight and find the way out. In the great vessels the openings of such organs are ragged flames, and open ones round lime rings. In
the last organ the body burns beyond the circle only, so from outside the safe place is the one that looks as usual.

A hit comes from the border and tells who it was by shape as well as colour: pink claws, an enemy germ; an icy white burst of splinters, the body;
orange waves from below, the fever. Where less motion is asked for, flames and ice stand still and the fever has no flash of its own.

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
| White cell | no eyes, several times a germ. Calm: a dim, half see-through ghost. Looking or coming: bone to ice, a hard edge, a glow, reaching ahead. Striking: swells, flares white, and a ball shows how far the blow goes. Turned: edge and glow in its side's colour | "?" when it looks for you, "!" when it comes; an arrow to the nearest one out of view |
| Item | golden bubble with the thing in it | none |
| A cell one can go into | a dark nucleus in a soft sea-green light, and a calm sea-green edge, in every organ | none |
| Any other cell or branch | dull and dark, nothing in it | none |
| What the button means | a strong lime edge that breathes round that cell, or lime rings close in on the spot in the wall | a small lime F |
| Sick cell | fills lime for your team, turns pink at once for an enemy, or with an enemy in it | none |
| A cell a killer T cell puts down | bone white and throbbing, seen from inside as well | none |
| What a germ throws or leaves | all of it in its side's colour: shots, clouds, nets, threads, lightning, the pieces of a burst cell | none |
| What a white cell does | icy white: its hits, and a cell a killer T cell puts down | none |
| Next stop in the great vessels | a lime ring of light in the opening; flames where that organ burns or soon will | the organ's name |
| Edge of the last safe zone | a wall of fire, and the body burns beyond it | none |

Colours: you `#c4f22a` lime; enemies `#ff2e93` magenta (red would drown in blood); teammates `#39b6ff`; items `#ffc21a`; immune white with
`#6b3cff`; orange `#ff8a3d` is what to press; moving orange to red-orange (`#ff7a1a`) is the fever; danger `#ff2146`. Nothing in the scenery may come near these.

A germ's doing is never told by its material. Acid is not yellow and a clot is not white: the shape says what it is, the colour whose it is,
and the side wins. Before, an enemy's acid was nearly the lime that means "you", threads and nets looked like the body's own, and the weapons
were named like it (Antibody, now a sickle cell: a red cell bent into a crescent, which flies like a boomerang). Whatever is right before the
lens thins out, and clouds stay thin enough to see a germ through.

A hit or a status effect never repaints a body: hits flash the outline, effects add something to it. A germ's hit throws round sparks in its
side's colour, the body's hit splinters of ice. No scenery may look like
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
