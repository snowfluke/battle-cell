# Battle Cell

A mosquito bites one person and lets 24 diseases in. Their island is that person: a land in the shape of a human body, with the heart as a mountain, the lungs as a forest
and the blood as rivers. They fight each other there while the immune system hunts all of them and the fever closes in. It is a battle royale for the browser, on phones and
computers. Play solo, in duos or in squads of four. Bots fill every empty place.

## Play now

```sh
bun install
bun run share
```

`share` builds the game, starts it on this computer and prints a public link for your friends.
It needs `cloudflared` (`brew install cloudflared`). The link works until you press Ctrl+C, and it changes each time.

To play on one computer or on the same Wi-Fi, run `bun run build && bun run start` and open the address it prints. It runs the same on a Mac, on Linux and on Windows.

`bun run start` writes one line about every person in every match to `plays.jsonl`: how long they lived, whom they met, hits, kills, what hurt them. No names
and no addresses, and the file stays on this computer. It is there to find out what goes wrong for real players. `PLAYLOG= bun server/index.ts` plays without it.

## Put it online for good

The game is one process that serves the page and the matches. Any host that runs a Docker container and
allows WebSockets will do, such as Fly.io, Railway, Render or a small VPS.

```sh
docker build -t battle-cell .
docker run -p 3000:3000 battle-cell
```

- Run **one** instance. Rooms live in memory, so players on two instances cannot meet.
- Turn off "scale to zero" and pick a region near your players.
- The port comes from `PORT`. `/healthz` answers when the server is up.
- `MAX_MATCHES` (30 by default) limits how many matches run at once. One takes 1 to 2% of a fast core.

## How it plays

Every match opens with the bite: from a person 1.75 m tall to a mosquito of 6 mm, to its needle, to you. Everybody sails over the land in one drop of its spit. Click where you want to land, and you jump and glide there by yourself. Find things, infect cells,
stay inside of the circle, and be the last one.

| Disease | Attack | Trait |
|---|---|---|
| Virus | **Virions** that chase their target | **Drain**: lunges and drinks health |
| Bacterium | **Toxin**, fast and far | **Divide**: a twin fights beside you |
| Fungus | **Spores**, a cloud at everything in front | **Sprout**: threads hold everyone near |
| Amoeba | **Lash**, one long arm that pulls its target in | **Engulf**: soaks up damage, then heals from it |
| Malaria | **Drill**, straight at the target | **New Coat**: nearly invisible, and the immune system forgets you |
| Prion | **Misfold ray**, stronger the longer it stays on | **Convert**: turns the nearest immune cell |

- **Colours.** Lime is you and what you can do. Pink is an enemy, blue your team, icy white the immune system, orange the fever, gold a thing to take. Whatever
  hurts you comes in its own colour, from its own side of the screen, and is named.
- **Click to attack.** The germ nearest your crosshair is marked. One click, and yours goes after it, round whatever is in between and into a cell too,
  and fights until one of you is dead. A sharp swing of the view or `F` lets go. Enemies nearby glow through whatever is in between.
- **One button does the rest.** `F`, or the lime button on a phone, always says what it does right now: jump, infect the cell you look at, hide, get out. Your germ then runs there by itself
  while you look around.
- **Pick your place.** Sixteen places have names, on the map and in the air. Click one, and your germ jumps in time and glides there by itself; steer, and you fly yourself. The best things lie in the brain, the heart, the liver and the spleen, and so do the most enemies. Two bots always come down near you.
- **Infect cells.** One bursts after three seconds. That heals you, makes you stronger and spills two items. Inside, only killer T
  cells can get at you, and enemies who come in after you. With both of you in there nothing grows, and whoever is left gets the cell.
- **Rivers** carry whoever is in them: bright blood away from the heart, dark blood back to it. Globes of fat throw you up high.
- **Take what you find.** Touching is enough. Whatever has a golden bubble is of use to you. Weapons have a few charges, sugar heals,
  membrane is armour.
- **Every kill has a price.** The immune system leaves you alone until you kill somebody. Then the picture freezes, and for 14 seconds every white cell
  around hunts you. A cell shakes them off within two seconds. Neutrophils are quick, macrophages swallow what they reach, killer T cells kill the
  cell you hide in. Their home is the spleen.
- **The fever** is a circle that closes in five times. The corner map shows how long it still stands, the next circle in lime and the way into it. Its edge is a wall of fire, and beyond it you burn. You can hear the patient complain.
- **Airdrops.** Twice in a match the needle comes back. A golden light shows where it lets a drop full of weapons fall, and everybody sees it.
- **Spores.** In a team, a dead germ leaves a spore. Stay with it for a moment to wake it.
- **Late friends** who open the link during a match take over a living bot, on your team if there is one.

| | Computer | Phone |
|---|---|---|
| Run, look | WASD, mouse | left thumb, right thumb |
| Jump | Space | small button |
| Do what the button says | F | lime button |
| Attack | click, or hold | tap the big button, or hold it. Your own attack also fires by itself (Settings) |
| Trait, dash | E or right button, Shift | buttons |
| Choose where to land | click it, from the needle or on the large map | tap it |
| Large map, and a tap on it marks a spot for you and your team | M | tap the small map |
| Mark what you look at for your team | Z or middle button | on the large map |

The view turns by itself while your germ goes somewhere, and after a target. Whoever gets sick from that can switch it off in Settings.

### What is to scale

Everything that lives on the land has its real size next to everything else there: germs, red cells, tissue cells, white cells, the mosquito's needle (one unit in the game is 1.2 micrometres). A cell is a house to a germ.
The land itself is a map. It is about 800 times smaller than the body it shows, like the island of any battle royale. Blood runs far slower than in life, and germs much smaller or larger than 3 µm are shown at about 3 µm.

## Work on it

```sh
bun run dev                    # rebuilds the client on every page load
bun run check                  # types, build, tests
bun run fly                    # fly over the land without a server
bun run land-check             # can everything be reached on foot, and how long does it take
bun run sim 20 solo            # bot-only matches at full speed, to check balance
bun run newcomer 48 touch      # how clumsy made-up beginners fare, to check that the game is neither too hard nor too easy
bun run play out virus:phone:8,20 amoeba:desktop:5,30   # plays the real page and takes pictures (server must be running)
bun run assets:land            # the land to public/land: heights, rivers, what stands where, its pictures and the map
bun run assets:land-models     # what stands on it, with Blender, to public/models/land.glb
bun run assets:models          # germs, white cells, things to take and the film, with Blender, to public/models
bun run assets:audio           # synthesiser to public/audio
```

| Folder | What is in it |
|---|---|
| `shared/` | Rules, items, the land, running and gliding, finding ways, aiming and wire format. The server and the client both run this code |
| `server/` | Matches, fights, immune system, bots, rooms |
| `client/` | Rendering, the opening film, input, sound, screens |
| `assets-src/` | Generators for the land, the models and the sounds. Everything in the game is made by these |
| `archive/` | Earlier versions, zipped. Delete them if you do not want them |

Change weapons in `shared/items.ts`, diseases, immune cells and the fever in `shared/rules.ts`, and the land in `assets-src/land/plan.ts` (shape, organs, rivers) and `place.ts` (what stands where).
If matches are too hard or too easy, turn `BOT_HITS.people` in `shared/rules.ts`: how hard bots hit people at the start and at the end.
[docs/design.md](docs/design.md) explains the ideas and the rules behind them.

The person is built from Blender Studio's Human Base Meshes (CC0). The Rubik font is under the SIL Open Font License
(`public/fonts/OFL.txt`).
