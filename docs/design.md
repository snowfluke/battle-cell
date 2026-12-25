# Battle Cell: design

Six diseases are bitten into one human by one mosquito. They come down on a land that is that human, fight each other while the immune
system hunts all of them, and the fever closes in from the edges. 24 germs, alone or in teams; empty places are filled with bots.

## Scale

**One unit is 1.2 micrometres for everything that stands on the land.** A germ is a ball 1.9 units across for the walls, about 2.6 long to
look at. Red cell 6.5 across. Tissue cell 14 to 27. Neutrophil 9, macrophage 16, killer T cell 6.6. The needle is 28 across. So a cell next to a germ is what a house is
next to a person, and that is what it is used as.

**The land itself is a map of the body, about 800 times smaller than the body is.** Its places lie as in a real person who lies on their back, and have the shape
of their organ, but the liver is 190 units wide and not 175,000. That is the bargain every battle royale makes with its island. What belongs to the shape of the body
(ribs, teeth, eyes, the outline) is in the scale of the map, what lives on it (cells, villi, fibres, glomeruli, dandruff) in the scale of the germs.

Also not to scale: blood runs about 13 units a second, some 30 times slower than in the thinnest vessels, and germs that are much smaller or larger than 3 um are shown at about 3
(`GERM_TEXT.size` tells each one's real size). Items are molecules and phages, drawn a thousand times too large.

Packed cells (skin, liver) have the shape packed cells have, a truncated octahedron with rounded edges: `packNorm` in `shared/land.ts`
for the walls, `packShape` in `client/render/shaders.ts` for the picture.

## Why an open land

"I think you need to think the map like a PUBG, Free Fire", said the owner of the game after the round before. Until then the world was five closed organs that hung in a loop
of blood vessels, and germs swam in three dimensions. Three things people know from any battle royale were impossible in it: to look at a map and pick a place, to see from
afar where one is, and to walk there. Nobody could say where they were, the way from organ to organ was a ride one could not steer, and "it closes" meant that a name on a
list was struck out. So the world was thrown away and made new, along what the two games have in common:

| There | Here |
|---|---|
| One island one can cross on foot | one land, 1200 by 2000 units, in the shape of a person. Head to foot takes about two minutes on foot |
| Named places with a character of their own | 16 of them: scalp, brain, mouth, lungs, heart, liver, stomach, spleen, kidneys, gut, bladder, biceps, hand, thigh, knee, foot |
| A plane, a jump, a parachute | a drop of the mosquito's spit sails over the land with all germs in it, one jumps out and comes down in a droplet of one's own |
| Houses to go into | about 390 cells: food, shelter and a level |
| Things that lie about | 190 of them beside the cells, more where it is dangerous |
| Cars | rivers. They carry whoever is in them |
| The zone | the fever: a circle that closes in, with a wall of fire |
| The small map, the large map, a pin | the same |
| The airdrop | the needle comes back with a drop full of things |

`Where` in `shared/land.ts` says where something is: out on the land, or in one cell. Things in different places cannot touch each other.

## One colour, one meaning

A player said: "I can't even differentiate whether the immune system is attacking me or another player, whether the cell can be infected or not."
They were right. Every hit had the same red arc, a white cell's hit threw the enemy's pink sparks, two thirds of all damage came from weapons that look
like the body's defence, the fever was nowhere in the picture, and 1,523 of 2,210 cells could not be infected and did not show it. Since then:

| Colour | Means | Nothing else may use it |
|---|---|---|
| Lime `#c4f22a` | you, and what you can do | the action button, a cell to infect, the way out |
| Pink `#ff2e93` | enemy germs, and all they throw | |
| Blue `#39b6ff` | your team | |
| Icy white `#f4fbff` | the immune system | its hit is a splash of white drops; hunted, white cells push in from all round |
| Orange `#ff7a1a` | the fever | its hit is waves from below; where it burns the picture is on fire |
| Gold `#ffc21a` | things to take | |
| Sea green, calm | a cell one can go into. Only the one the button means is lime, or hundreds would be | |

It holds for bodies, projectiles, sparks, signs, borders and the piece that falls off the player's own bar of health, which also shows for a moment the sign
of whoever took it. Only the large button of the menus is orange as well, where nothing can burn.

## One button

Going to an exact spot and pushing against a wall that gives way after a while is what people gave up on. So there is
one action button (F, or the lime one on a phone). It says what it does right now, and then the germ does it by itself while the player looks
around and shoots. `shared/act.ts` decides and steers; the game, the tests and the made-up beginners all use it.

**Pressing it must always do the good thing.** People press a lit button without reading it, so it never offers anything that could harm. While
the germ does it the button says so (Going in, On the way, Getting out). "Hiding" stood there while one was still out in the open, and all three players of a round took it at its word. It used to fade instead, which looked switched off, and people pressed again.

| Where | The button |
|---|---|
| In the drop | Jump. Whoever has marked a place jumps by themselves, as soon as they can glide there |
| On the way down | nothing |
| On the land | Infect. Go in, if there is an enemy in that cell: it said "Follow", and nobody knew whom. Hide, for whoever is hunted or nearly dead: then never into a cell with an enemy in it. Never into one that burns, or will within the 9 s it takes to get there and burst it (`willBurn`): it once led a player away from the circle, with the fire a second behind them. Whoever flees does not choose with the crosshair: it is the nearest cell up to 95 units away, and none that a white cell stands before, or the way to safety leads through its mouth |
| Outside of the next circle, when it is time | To the circle: the germ runs there by itself, along the way on foot (`mustRun`). Only where that is more than 40 units, or where it burns already: in the last small circles a cell to heal in is worth more. Whoever has to hide is shown the hiding place first |
| Inside a cell | nothing, or Get out while an enemy is in it or a killer T cell works on it. The cell bursts after 3 s by itself |
| Near a teammate's spore | Wake |

Which cell: the one under the crosshair. Else the one nearest to it on the screen, else the nearest. It gets a lime edge that breathes, before one presses. The germ runs there round whatever stands
in the way (`shared/ways.ts`), and only "back" or a step aside stops it. It gives up after two seconds in which the way that is left has not become shorter.

People press a button twice to be sure, and they press it just as its words change. So a second press never stops anything, a press in the quarter of a second after a change still means what the button said before, and one that comes up to
0.6 s too early counts as soon as there is something to press (but for "Get out": nobody pressed that). On a poor line the server may take back a step that the page
has already shown; the germ then takes it again.

A membrane only lets in whoever means it. Before, whoever pushed against a cell got in after a while, and people found themselves in one in the middle of a fight. A dash gets one out of a cell.
An attack or a trait that lunges does not, unless there is somebody in there to go for: malaria drilled itself out of its own hiding place with every click, and the virus with E.

## The land

`assets-src/land` makes it, and nothing else does: `bun run assets:land` writes `public/land`, always the same.

- `plan.ts`: the outline, the organs, the bones and the rivers as shapes. Everything else follows from it.
- `relief.ts`: how high the ground is, what it is made of, where the water is. The heart is a mountain, the brain a maze of ridges, the liver a floor of hexagons, the stomach a bowl
  with a lake of acid, long bones are ridges with a valley of marrow. The skin is a wall round all of it.
- `place.ts`: what stands where. **A thing may only stand where one can still get round it** (`claim`): placed by chance alone, cells and villi closed rings, and whoever came down
  in one was locked in. A cell or a thing that cannot be reached on foot is left out.
- `paint.ts`, `detail.ts`: the pictures of the ground, from above and close up, and the map. From the needle it has to read as a plate in an atlas of anatomy, on foot as a landscape under an electron microscope.
- `models/`: what stands there, made in Blender: hairs with their scales, dandruff, papillae, teeth (two are missing: those are the gates), nerve cells, airways, villi, glomeruli, fat, lymph nodes.
  What stands there has to read as something of a body: rounded, grown, with a surface. Faceted crystals and stones were taken for rocks and for plants of another game, and dandruff for torn paper. So gout is a chalky lump, and
  where a stone lies in muscle or loose tissue, where there is none in a body, a lymph node is drawn instead (`seenAs` in `client/render/land/props.ts`).

The blood runs from the heart round the arms and the head and back, and round the legs and back: two rivers that nowhere cross. In life there is a vessel out and one back for each limb,
and so there is here: bright on the way out, dark on the way back. A river carries whoever is in it at up to 13 units a second; a germ runs 16.5 and wades 14.9, so one can always get out.

The ground is triangles, four units wide, and germs stand on the very triangles that are drawn (`Land.floor`, `cutAcross`). With a smooth surface in between they stood in the ground up to their middle on steep slopes.
One climbs up to 60 degrees; `Ways` only takes slopes of 48, to have something to spare. Fat globes throw whoever lands on them up high. `bun run land-check` tells how much of the land can be walked on and how long it takes from the heart to everywhere.

**In a cell there is no ground.** The lens is mostly outside of the cell, and the land is drawn round it. None of it is drawn inside of the cell the player is in, or between the cell and the lens (`aroundRoom` in
`client/render/shaders.ts`). Before, the ground ran through every cell and was taken for a slab that floats in it.

**The lens.** It looks over the germ's shoulder on an arm of 10.5 units, and the arm is a spring, as in PUBG (`springArm` in `shared/aim.ts`): it climbs over small bumps, and where the ground stands in the way for good it gets
shorter and looks down on the germ from above. Before, the lens went into hills and out on the other side of ridges, because ground is not drawn from behind; first-time players gave "moving about" 5 of 10 for it. Now the line from
the lens to the germ is free of ground from every spot and in every direction, and the arm keeps at least 60% of its length in 97 of 100. The view leans with slopes, and with a wall at one's back it looks down as far as it takes to see the germ (`leanAt`). The page and the server work it out alike, because what is
under the crosshair is what one aims at; the page only eases it. **What stands between the lens and the germ, or right before the lens, goes as a whole** in an eighth of a second: scenery is not drawn (`Standing` in
`client/render/land/props.ts`, which asks points on its surface), a cell and a white cell are a thin veil. It took three tries. Dots were taken for a rendering fault by three players out of three. A hole with a clean edge showed the inner wall of a rib and corners as
sharp as knives, and in each of four rounds somebody called that broken. What is only half see-through is a smear over half the picture.

A jump lifts the germ in the picture by half of its height, and the lens goes along with the rest: when it went along with all of it, nobody saw that they had jumped. A dash widens the picture for a third of a second.

## A match

1. **The bite, 15 s.** One continuous zoom: a person (1.75 m), the inner forearm, the mosquito (6 mm), its needle (0.035 mm), the skin
   from inside. Can be skipped; the countdown goes on.
2. **The drop, 17 s.** What the needle has spat out sails over the land in a straight line, another one in every match: one clear drop with all germs in it, the plane of this game. The needle itself is not drawn any more: five of six players took what was to be seen of it for a cone of light or for broken geometry, and it hid the land. The names of the places stand over them, and the
   corner map shows the line. The first thing the game says is "Click where you want to land" ("Tap" on a phone), and that is all there is to it: a click on a name, or on any spot of the land,
   marks it (`Game.tap`), and the germ jumps by itself as soon as it can glide there, or once the drop only gets further away from it (`Game.canReach`). With "Click where you want to land" and "Jump" side by side three of three did not know which of the two
   it was. The mark carries the name of the place, and the name under the crosshair is lime. The large map does the same and closes after the click. It used to be the only way: one player tapped the name in the picture,
   and nothing happened; two did not know that the map had to be closed again. Whoever wants to jump over a place lets go with the button or Space, which newcomers are only told after seven seconds without a mark. Whoever does neither is let go of at the end.
3. **Coming down.** Whoever has marked a spot glides there by themselves, as in Free Fire, and as fast as they can be without coming down short of it (`glideTo`); a hand on the keys takes over. The mark
   has then done its work and goes: left standing, it was taken for the way into the circle. Else one steers with the keys; looking down falls faster. From 300 units up one gets about 600 to any side, so nearly any
   place can be reached from somewhere along the line. High up one crosses the gap between an arm and the chest, or between the legs; whoever sinks low beyond the skin is brought back over the body. Nobody can be hurt or
   marked on the way, and for 3.5 s after it (a bubble shows it). Attacking, or a trait that hurts someone, ends that protection.
4. **The circle.** It is told from the start where it will be. Five times it stands still for a while and then closes in: to 430 units, 235, 115, 45, and at last to nothing. The next one always lies inside of the last, and ends on ground
   one can stand on. **Nobody is asked for more than they can do** (`planFever`, `Ways.longest`): from anywhere in a circle there is a way on foot into the next one that does not leave the first, and it takes at most 65% of the time until that has half closed.
   Planned by geometry alone, one match in four had a circle that somebody could not reach: a player stood in one leg, the next circle was in the other, 47 seconds of way in 24 seconds of time and with fire all along, "a long burn with nothing to decide". Beyond it the fever burns, 3 health a second at first and 15 at the end. The corner map shows the clock, the next circle in lime and the way into it; whoever will be outside is told 20 s before, or earlier
   if they have a long way to go. **That way is the one on foot** (`WayIn`), on both maps and for the sign, which says how many seconds it takes: nobody has a feeling for how far a germ gets in one. The page goes through the land once for every circle, a little in every picture. It matters: one time in twelve it is half as long again as the straight line or more, which may cross the gap between
   the legs. "It felt like the game had lied to me", said a player whom the straight line had led into the skin.
5. **The airdrop.** 36 and 94 seconds after the needle is empty it comes back, somewhere inside of the next circle. A golden light stands there and a drop on every map, and 11 s later three weapons, two membranes and
   sugar lie on the ground. Half of the bots near by run for it too.
6. **The last circle.** Last team alive wins. About four minutes in all.

**Which cells.** All of them. In the world before, two in three could not be entered and looked like the others.

**Infecting.** Be inside a cell for 3 s, a little less with every level. It bursts: health, progress to the next level (up to five: more
damage, more health), two items. The cell glows in the colour of whoever is busy in it. With two sides in one cell nothing
grows, and whoever is left gets it. Before, a cell was a trap door: who fled into one was healed when it burst, and who followed got hurt.
The levels take 1, 3, 7, 13 and 21 cells: the first come fast, the last is for whoever keeps at it to the end. Everybody begins at level 1 of 6.

**Items.** Run over them to take them. Weapons have a few charges, told by a golden number at the button, and then your own attack is back. Another weapon is only taken once two
thirds of those are gone: before, people lost full ones by running past something. The name of what one has just taken stands over the germ in gold for a moment: weapons changed "without a word". Sugar heals, membrane is armour. `takes` in
`shared/items.ts` decides what is taken. What it refuses has no golden bubble for that player: when it had, simulated beginners
circled such things until somebody killed them.

**Fighting.** There is always a crosshair. Click, and the germ goes for whoever is marked: it runs there, round whatever is in between and into a cell as
well, keeps its distance, and fights until one of the two is dead, or until it has seen nothing of the other for 8 s. Holding the button does the same for as
long as it is held. A sharp swing of the view, or the action button, lets go (`shared/fight.ts`). The view goes with the target, at up to 4.2 radians a second, because nobody can keep a crosshair
by hand on something that runs round it. A click never does nothing while there is somebody within 62 units: with nobody under
the crosshair it goes for whoever has just hurt the player, else for the one nearest to the crosshair on the screen, else for the nearest one.

**What is marked is what gets hit.** The page tells the server whom it has marked, and the server takes that if it can be hit at all. Before, it worked out
for itself who was meant, and it measured the angle from the germ, while the player looks from behind and above it. So within 7 units an attack
at somebody in the middle of the picture counted one time in five, and the view, which followed the target, moved it to exactly that dead spot. That was the
main reason why people killed nobody. `pickTarget` in `shared/aim.ts` measures from the lens, and a test holds the enemy in the middle of the picture for every
germ, distance and side.

**Enemies show through things.** Within 62 units their shape glows
through whatever is in between. Up to 150 units away, or behind the player, an arrow on a ring round the crosshair points at the nearest one: that is where people look, and
at the border of the screen nobody saw it. Beyond, the corner map shows whoever attacks within 170 units for three seconds: the sound of shots, for everybody. While the germ waits in a cell the view turns to the nearest enemy by itself, unless a hand is on the mouse. In its
coat the malaria germ shows none of this.

White cells do not get in the way: a germ in plain sight is marked before any of them, shots at it pass them, and one that hides the player or the target turns thin. Out of
a fight for 5 s, wounds close. There are no numbers of damage: the target flashes, and the piece it has lost stays white in its bar for a moment before
it falls off.

**Who was that, and from where?** A blow leaves a mark on a ring round the crosshair, on the side it came from, as in every shooter: ahead is up, behind is down. It is a thin piece of the ring with an arrow on it, pink for a germ, icy white
for the immune system, and the border of the picture glows softly on the same side. The ring is wide enough to pass outside of one's own germ and its bar. That was the one thing that all three first-time players on the open land asked for: until then claws came up in the
same two corners, wherever the enemy stood. **One sign for one thing:** for four rounds the mark was a thick crescent, with claws across the border beside it, and in the fifth all three asked for less. The crescent had the shape of the sickles that fly about, the claws "could
also have meant the white cell". Where an arrow with the attacker's name points the same way there is no mark at all. Whoever hurts the player is also named for three seconds, with an arrow if they are not on the screen: a germ by its name in pink, "White cell" in icy white. The piece that falls off the own bar has the
same colour, and each of the three its own pitch. The last line of a match names who really did it: it used to name the germ that had hit last ("Pox Populi got you") when a white cell had, because that germ gets the credit.

**The end.** Nothing on the screen but the place and who did it, "2nd. Pox Populi got you", or "You win", for a good two seconds, and only then the results. Whoever fell as the last one used to see every sign vanish at once,
and one player did not know that they were dead. One's own kills stand under the number of germs that are left, from the first one on.

**Nearly dead,** below 35% health (`LOW`), the picture gets dark from the border inwards and beats, the bar grows and blinks, the heart races and the button says
"Hide". Two of three players of a round had died in a picture as calm as ever. Dark has no colour, because each colour is somebody. Armour is a white bar of its own
above the health, with a shield on it: as a stripe inside it, it was taken for a shine, for damage and for health, and without the shield nobody guessed what it was. In the open it is said once more in words: "Nearly dead. A cell heals you".

**A click never does nothing.** It goes for whoever is under the crosshair, else on the screen, else for whoever has just hurt the player, else for somebody near. But not for somebody in their coat, and for seven seconds not for whoever has swung round and runs away. The same with a button that is held down all the time, as many do: it used to be dead after "Infect" had been
pressed in between, and one player stood there for twelve seconds, shot at, holding it. The attack always has a name on its button, and after the last shot of a weapon it says once that one's own never runs out.
**What one has found is saved** for whoever is marked and in reach (`Fight.fires`): with the button held down it used to be empty within seconds, into whatever white cell came by. Three players in two rounds believed that their weapon did nothing. One single click always throws.
**One click also follows into a cell** whoever slips into one (`Fight.steer`). A germ used to stop at the wall, "Chasing", for eight seconds, and its player thought that the game was stuck. **What does nothing says why:** Sprout and Convert are kept
where there is nobody to hold or to turn, and then it says "Nobody near enough" or "No white cell near". Whoever is held by threads reads "Held" over their germ.

**How hard it is.** A kill takes about two seconds of hits. When it took four, most targets got away: into a cell, out of reach, or healed.
For the same reason a bot that a person has just hit stays in the open and faces them, instead of slipping away with its last bit of health.
On people bots begin gently and get dangerous until the last circle (`BOT_HITS.people`), and on somebody who has not killed anybody yet they hit a
third as hard: nobody should be out before their first kill.

`bun run newcomer` plays made-up beginners. They are clumsy on purpose: a third of a second to a second and a half to react, up to 15 degrees off, turning as slowly as
70 degrees a second, half of them clicking instead of holding, pressing the button late and in the middle of a fight. **Three times this script said the game was easy
while its owner had not killed anybody:** because it aimed well, because it aimed from the germ and not from the lens, and because it saw every enemy at once and
never pressed the wrong thing. What a simulation leaves out because "nobody would do that" is where the game is broken.

| Made-up beginners, 96 matches each | Kills | Nobody killed | Fights won | First kill | Out within a minute | Place | Won |
|---|---|---|---|---|---|---|---|
| The clumsiest, first rules of all (48) | 0.13 | 88% | | | | | |
| The clumsiest, now | 2.5 | 5% | 91% | 38 s | 10% | 8 | 7% |
| All of them, now | 4.4 | 2% | 91% | 28 s | 5% | 5 | 20% |
| All of them on a phone, now | 4.5 | 1% | 88% | 27 s | 2% | 4 | 14% |

First kill, place: half of them were faster or better. Of these 288 matches a germ ended 242, a white cell 4 and the fever 3, and 39 were won.

**Nobody dies in one volley.** What bots and white cells together take from a person counts in full up to 26 health at once and 12 a second, at the end of a match 60
and 28; what comes on top counts a third (`MERCY`). "I went from a full bar to dead with nothing I could react to", said two of six players. People among themselves know
no such mercy.

**Duels.** Only one bot at a time goes for the same person until the first circle has closed, two until the second has, and three from then on (`BOT_CROWD`).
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
one in three had another cause than the player thought. All of this was still on the old map of closed organs.

**Five rounds on the open land,** two on a computer and one on a phone each time, all of them told that they know PUBG and Free Fire well. The numbers of one round stand in no order.

| | Round 10 | Round 11 | Round 12 | Round 13 | Round 14 |
|---|---|---|---|---|---|
| Choosing where to land | 8, 7, 6 | 8, 8, 8 | 8, 7, 8 | 8, 9, 6 | 7, 6, 7 |
| Finding one's way | 6, 7, 7 | 6, 6, 4 | 6, 6, 4 | 5, 8, 6 | 8, 8, 6 |
| Knowing the circle | 5, 6, 7 | 4, 6, 7 | 5, 7, 5 | 3, 7, 7 | 9, 9, 6 |
| Looks of the land | 8, 8, 7 | 7, 6, 7 | 7, 7, 7 | 7, 8, 8 | 7, 7, 8 |
| Moving about | 6, 5, 5 | 5, -, 4 | -, 6, 4 | 6, 6, 4 | 6, 6, 6 |
| Infecting | 8, 8, 8 | 7, 8, 8 | 8, 6, 8 | 7, 8, 8 | 7, 8, 7 |
| Killing | 7, 6, 5 | 6, 3, 6 | 6, 7, 6 | 7, 7, 6 | 6, 7, 8 |
| Knowing who hurts me | 5, 4, 4 | 3, 6, 7 | 8, 8, 9 | 6, 8, 7 | 6, 7, 8 |
| Calm screen | 6, 5, 5 | 5, 5, 6 | 5, 5, 6 | 3, 6, 4 | 4, 5, 4 |
| Fun | 7, 8, 7 | 6, 6, 7 | 6, 7, 6 | 7, 8, 7 | 7, 8, 8 |
| Kills | 2, 6, 2 | 2, 1, 3 | 3, 3, 2 | 2, 3, 4 | 5, 6, 7 |

In round 11 the computer was so busy that the clocks of page and server drifted apart. Since round 12 both stop by themselves after exactly the time a step takes. What the rounds found and what became of it stands with each thing in this document: circles that nobody could
reach in time (one match in four), a hiding place behind the white cell one fled from, a germ that stood before a cell for eight seconds, a mouth that looked like a cave, ribs cut into shards by the lens.
"This is better than PUBG", said one in round 14 about the way into the circle, which had got a 3 the round before. What was left is the fight itself: too many signs at once. The marks, the claws, white cells that broke into splinters near the lens, words across one's own bar and a germ that
slid out of the picture were changed after that round, and looked at in three more matches, but nobody has played with it yet.

**Visitors.** On a land this size people hardly meet anybody by chance, and whoever comes down in a foot would have nobody to kill. So wherever a person jumps, two bots come down 45 to 90 units
away. Whoever has had no enemy within 55 units for 2.5 s after that gets a visitor (`VISIT`): the nearest bot that has nothing better to do comes close and
waits for them to come out of their cell. One at a time. That starts in the quiet phase, in which it does not hit back.

**The quiet start.** Until 14 s after the needle is empty no bot attacks a person and no immune cell hunts anyone.

**Immune system.** It has one rule: **kill somebody, and it hunts you.** For 14 seconds every white cell within 110 units comes, out of the rivers as well. The screen
says "Hunted" with the seconds left and "Your kill woke the white cells. Hide in a cell", where they run nine times as fast; nobody is found there. A sign on that cell, or an arrow to it, says "Hide" and how far it is. **For the first
three seconds none of them strikes** (`HUNT.start`): the big one that happened to stand beside a player had taken 75 health before they had read a word, and "I did exactly what the screen told me and still died" is the end of all trust in a button. Otherwise white
cells let a germ be, unless it bumps into one, and the one it has hurt on purpose. When the hunt ends it ends: for 6 s they do not even mind being bumped into. Before,
they waited outside the cell and bit whoever came out of it, right after "They have lost you", in eleven of eleven tries, because the burst had hurt them. Another kill
begins a new hunt. There used to be a noise from 0 to 100 with three states, and a player "couldn't tell what is happening": the
states came and went without anything one had done just then. Among bots white cells do about a fifth of all killing.

Killer T cells spot sick cells and kill them with you inside. That takes them 2.4 s, in which the infection stands still and you are told to get
out, which takes about one. The button never leads into a cell they are at work on. They come with the first circle. Until 14 s after
the needle is empty nobody immune hunts at all. Every place has its guards. The spleen is their home: most of them, best loot.

**Dying in a team** leaves a spore. A teammate next to it for 2.4 s wakes you. In a river it drifts with the blood, as the teammate does.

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
- **What lasts has a banner,** in the same place and only one: the fever ("Fever in 18 s. Get into the circle", and only for whoever is outside of the next one), the hunt ("Hunted 12 s. Your kill woke the white cells. Hide in a cell").
  Without the "s" one player took the number for that of the hunters. It has the colour of its cause and counts down, and it stays until it is over. Before, such things were said once per browser and never again.

- **One thing to press.** The button says one or two words. Trait and Dash come once the first cell has burst. A name stays under a thing until
  its owner has used it once, and always under the attack, which changes. In a fight the action button goes quiet, so that only one thing calls.
- **Lessons** (`client/coach.ts`) are one short line each, once, and only while nothing else is being said and nobody has just hurt the player: what to press, what the trait does, that the fever closes in
  and where one sees the circle, what the first item of each kind is, and that the blood carries one along: with the stream one is nearly twice as fast as on foot, and nobody had found out. The first white cell of each kind says itself what it is. Cutting these as well was one cut too many: all three
  players of that round asked for them.
- **Two maps** (`client/ui/map.ts`), because everybody who knows PUBG or Free Fire looks for them. The one in the corner is a window of 340 units round the player, north up: a lime arrow, what burns in orange stripes,
  the next circle in lime, a dashed line into it, teammates, marks, who has just attacked, the airdrop, and under it the clock. In the needle it shows the whole body and the line of the flight. The large one (M, or a tap) has the names, and says what the two rings and the golden drop are. One zooms and drags it, and a
  click marks a spot, for the team as well. The settings are there too.
- **Names in the air.** On the way down the places are named in the picture itself. On foot the name of a place is said once when one comes into it.

**Hidden and hunted** differ in light, shape and sound, so nobody has to read them. Hidden: nothing. Hunted: for a third of a second it is dark
but for the own germ and the music stops; then the colour has drained out of the body, which is a flat grey, and white cells push in from the border all round
and knead, soft and opaque with grain and lobed nucleus (CSS, `#edge i`), and the button says "Hide". It was a blue body with ferns of ice before, and six of six
first-time players read it as freezing: nothing about it is cold now. No red or yellow in the picture: red read as being hit. For a while antibodies stuck to the germ as well, as they do in a real body. They went out again:
an antibody was then also a weapon, and none of three players could tell the Y shapes in four colours apart. Where it burns, that counts and not
the hunt: one order at a time, one border at a time.

**Fire is the fever and nothing else** (`uHeat`, `feverHeat` in `shared/fever.ts`). Before, no part of the 3D picture showed it. The edge of
the circle is a wall of flames up to 120 units high, to be seen and heard from far away. Close by it is single tongues with gaps, and the land goes on behind them: as one sheet it looked like a hole in the world. Near it the haze warms and sparks rise. Beyond it everything
is orange and red-orange, and flames climb along the border of the screen. Germs, white cells and things to take keep their own colours, so
one can still fight and find the way out. From the needle one sees at a glance what is left.

A hit glows from the border on the side it came from, pink for a germ and white for the body, and the fever's comes as waves from below. The same colour falls off one's own bar, with a small sign beside it: a germ, a white cell or a flame.

**Start screen, lobby and results** are one place, the shore below the heart with the lungs and ribs behind it, with real germs in it (`client/stage.ts`). The style sheet says where each stands:
every germ is drawn exactly where an element of the page is, so nothing can cover anything else, and each can be pressed, reached with the keyboard
and read aloud. In the lobby others come in, teams float in bubbles, and a free place is a ring with a plus.

Everything that can be pressed is a round cell, everything that is said stands free with a thick outline.

The scenery was calmed down as well. `restless` measures how much neighbouring parts of the picture differ, at nine fixed places: 2.0 before, 0.6
now. In the same pictures the own germ stands out from what is around it half as much again as before.

## Telling things apart

The land is dim and muted, one family of colours for each place: if it is saturated, it matters. Each place also tints ground, things and blood a little (`client/render/land/air.ts`), so that neighbours differ on foot: the liver
dark brown, the stomach ochre, the thigh red, the knee cool. Cells are never tinted. Every category has its own colour and shape.

| Category | In the world | Sign |
|---|---|---|
| You | your germ with a lime rim, always in the middle | level and health above it; "You" for the first moments |
| Enemy germ | hot magenta rim light, glowing eyes | name, level and health while you fight it |
| Teammate | cool blue rim light | name; health when hurt; an arrow when far away |
| White cell | no eyes, several times a germ. Calm: a solid, matt, dull body, arms and hairs drawn in. Looking or coming: icy white, a cold edge, a glow, reaching ahead. Striking: swells, flares white and opens a mouth full of teeth, and a ring on the ground shows how far the blow goes. With a ruffled lip and rings of light running into it, as real ones have, three of three took it for a cave, and one wanted to hide in it. Turned: edge and glow in its side's colour. Where it would hide the germ, or the lens is in it: a soft veil, only its nearest side drawn | an arrow to the nearest one that hunts you and is out of view |
| Item | golden bubble with the thing in it | the name of the nearest one, while there is time to read |
| A cell one can go into | a dark nucleus in a soft sea-green light, and a calm sea-green edge, everywhere | none |
| What the button means | a strong lime edge that breathes round that cell | a small lime F on it, or on the ring round the crosshair with an arrow while it is out of view. To hide in, also "Hide" and how far |
| Sick cell | fills lime for your team, turns pink at once for an enemy, or with an enemy in it | none |
| A cell a killer T cell puts down | bone white and throbbing, seen from inside as well | none |
| What a germ throws or leaves | all of it in its side's colour: shots, clouds, nets, threads, lightning, the pieces of a burst cell | none |
| What a white cell does | icy white: its hits, and a cell a killer T cell puts down | none |
| Edge of the circle | a wall of fire, and the land burns beyond it | orange on both maps; a lime arrow or ring on the way into it, with the seconds it takes, for whoever is outside |
| Airdrop | a thin golden light up to the sky, golden bubbles that fall | a golden drop on both maps |
| Whatever is in the air | a soft dark spot on the ground under it | none |

Colours: you `#c4f22a` lime; enemies `#ff2e93` magenta (red would drown in blood); teammates `#39b6ff`; items `#ffc21a`; immune white with
`#6b3cff`; orange `#ff8a3d` is what to press; moving orange to red-orange (`#ff7a1a`) is the fever; danger `#ff2146`. Nothing in the scenery may come near these.

A germ's doing is never told by its material. Acid is not yellow and a clot is not white: the shape says what it is, the colour whose it is,
and the side wins. Before, an enemy's acid was nearly the lime that means "you", threads and nets looked like the body's own, and the weapons
were named like it (Antibody, now a sickle cell: a red cell bent into a crescent, which flies like a boomerang). Whatever is right before the
lens thins out, and clouds stay thin enough to see a germ through.

A hit or a status effect never repaints a body: hits flash the outline, effects add something to it. A germ's hit throws round sparks in its
side's colour, the body's hit white drops. No scenery may look like
something to pick up: no loose little balls or capsules at item size.

## Controls

Run where you look. In menus Enter presses the large button. Desktop: WASD and mouse, Space jump, F for the action button, left button attack, right button or E trait, Shift dash,
M map, Z marks a spot for the team. The first key catches the mouse; the map lets it go again. Phone: left thumb runs, right
thumb looks (the stick is only there while it is used), five buttons (attack, action, jump, trait, dash); dragging from the attack button also looks. While the germ does something by itself
the view turns there, and in a fight it goes with the target. On a phone the germ's own attack
fires by itself at what is marked (Settings); a found weapon never does, because nobody wants to lose its few charges without having pressed
anything. Whoever looks around themselves is left alone, and Settings has a switch for both, which starts off where the system asks for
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
- `shared/` runs on both sides: the land and what one bumps into (`land.ts`), running, jumping and gliding (`body.ts`), ways round things (`ways.ts`), the action button (`act.ts`), the
  circle (`fever.ts`), the needle (`flight.ts`), aiming, rules, items, protocol.
- `server/` is authoritative: 30 ticks a second, 15 snapshots a second, each client only gets what is within 190 units. A tick of a full match takes about 0.3 ms.
- `client/` predicts its own germ with the same `stepBody`, draws others a few ticks in the past.
- A room nobody is connected to stands still and closes after 20 s. Of the matches that only bots still play, one a tick is played on by 24 ticks
  (`server/lobby.ts`), so that the others stay smooth. How many run at once is limited.
- The server runs in three places, and only what differs between them has a file of its own: with Bun (`server/index.ts`), on Cloudflare (`server/cloud.ts`), and in the page itself, in a
  thread of its own (`server/page.ts`), for whoever plays alone. `lobby.ts`, `room.ts`, `connection.ts` and everything below know nothing of the place, and use neither files nor clocks.
- On Cloudflare the clock stands still while code runs. So nothing there measures how long something takes; work is counted in ticks.
- The page sends two inputs in one message, because on the free plan messages are what runs out first. Something pressed is sent at once, and the server plays everything up to it at once.
  Otherwise it plays one input a tick, so that a germ moves evenly for the others even if the line delivers in bursts.
- `server/budget.ts` counts what a day on Cloudflare has cost and closes the game before other projects of the account would suffer.
- A room code is a place and does not wear out: whoever comes with a code finds the room, or it is opened again (`Lobby.find`). Whoever makes a room on a phone goes to another app to send the
  link, and the phone drops the line meanwhile. It also brings everybody together again when the server has been restarted.
- Whoever presses Invite in quick play waits for the friend: the countdown ends and the room is theirs.
- Lines die without a word on phones. The page asks for a sign of life when somebody comes back to it, and says one itself every half minute; the server cuts a line on which it has heard
  nothing for two and a half minutes.
- What breaks in one room ends that room only (`Lobby.contain`), because on Cloudflare all rooms live in one process.
- The page fetches the land and the models, shows the menu, and then fetches the film and the sounds.
- `assets-src/land` writes `public/land` and, with Blender, `public/models/land.glb`; `assets-src/blender` writes the other models; `assets-src/audio`
  writes `public/audio`.
- `bun scripts/fly.ts` flies over the land without a server and takes pictures; `bun scripts/map-shots.ts` does the same for the two maps.
