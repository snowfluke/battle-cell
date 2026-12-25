# Battle Cell

A mosquito bites one person and lets 24 diseases in. They fight each other between real cells and in a real bloodstream, while the
immune system hunts all of them. It is a battle royale for the browser, on phones and computers. Play solo, in duos or in squads of
four. Bots fill every empty place.

## Play now

```sh
bun install
bun run share
```

`share` builds the game, starts it on this computer and prints a public link for your friends.
It needs `cloudflared` (`brew install cloudflared`). The link works until you press Ctrl+C, and it changes each time.

To play on one computer or on the same Wi-Fi, run `bun run build && bun run start` and open the address it prints.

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

Every match opens with the bite: from a person 1.75 m tall to a mosquito of 6 mm, to its needle, to you. Leave the needle in the skin,
or stay until it breaks into a vein and let the blood take you.

| Disease | Attack | Trait |
|---|---|---|
| Virus | **Virions** that chase their target | **Drain**: lunges and drinks health |
| Bacterium | **Toxin**, fast and far | **Divide**: a twin fights beside you |
| Fungus | **Spores**, a cloud at everything in front | **Sprout**: threads hold everyone near |
| Amoeba | **Lash**, one long arm that pulls its target in | **Engulf**: soaks up damage, then heals from it |
| Malaria | **Drill**, straight at the target | **New Coat**: nearly invisible, and the immune system forgets you |
| Prion | **Misfold ray**, stronger the longer it stays on | **Convert**: turns the nearest immune cell |

- **Colours.** Lime is you and what you can do. Pink is an enemy, blue your team, icy white the immune system, orange the fever, gold a thing to take. Whatever
  hurts you comes in its own colour, and is named.
- **Click to attack.** The germ nearest your crosshair is marked. One click, and yours goes after it, round whatever is in between and into a cell too,
  and fights until one of you is dead. A sharp swing of the view or `F` lets go. Enemies nearby glow through whatever is in between.
- **One button does the rest.** `F`, or the lime button on a phone, always says what it does right now: infect the cell you look at, get out of
  the blood, hide. Your germ then does it by itself while you look around.
- **Infect cells.** One bursts after three seconds. That heals you, makes you stronger and spills two items. Inside, only killer T
  cells can get at you, and enemies who come in after you. With both of you in there nothing grows, and whoever is left gets the cell.
- **Ride the blood.** The great vessels pass the heart, lungs, brain, skin, liver and spleen. You always get out by yourself at the next organ that is
  open, the screen counts down to it, and the button makes it quicker. Pick an organ on the body map to go to that one.
- **Take what you find.** Touching is enough. Whatever has a golden bubble is of use to you. Weapons have a few charges, sugar heals,
  membrane is armour.
- **Every kill has a price.** The immune system leaves you alone until you kill somebody. Then the picture freezes, and for 14 seconds every white cell
  around hunts you. A cell shakes them off within two seconds. Neutrophils follow you through walls, macrophages swallow what they reach, killer T cells kill the
  cell you hide in. Their home is the spleen, and so is the best loot.
- **The fever** closes the organs in pairs, then shrinks what is left. The picture warms before, with a countdown, and is on fire when it burns. The button
  takes you to the way out, and the blood carries you off. You can hear the patient complain.
- **Spores.** In a team, a dead germ leaves a spore. Stay with it for a moment to wake it.
- **Late friends** who open the link during a match take over a living bot, on your team if there is one.

| | Computer | Phone |
|---|---|---|
| Swim, look | WASD, mouse | left thumb, right thumb |
| Do what the button says | F | lime button |
| Attack | click, or hold | tap the big button, or hold it. Your own attack also fires by itself (Settings) |
| Up, down | Space, C | look that way |
| Trait, dash | E or right button, Shift | buttons |
| Body map, pick an organ to go there | M, then 1 to 5 or a click | tap the small body |
| Mark a spot for your team | Z or middle button | pick an organ on the body map |

The view turns by itself with the stream, on a journey and after a target. Whoever gets sick from that can switch it off in Settings.

### What is to scale

One unit in the game is 1.2 micrometres, in every organ. Germs, red cells, capillaries, tissue cells and white cells have their real
sizes next to each other. Three things cheat, and the game says so: the great vessels and the heart are far too narrow (a real aorta is
25,000 units wide), blood runs about 30 times slower than in life, and germs much smaller or larger than 3 µm are shown at about 3 µm.

## Work on it

```sh
bun run dev                    # rebuilds the client on every page load
bun run check                  # types, build, tests
bun run fly                    # swim through the body without a server
bun run sim 20 solo            # bot-only matches at full speed, to check balance
bun run newcomer 48 touch      # how clumsy made-up beginners fare, to check that the game is neither too hard nor too easy
bun run play out virus:phone:8,20 amoeba:desktop:5,30   # plays the real page and takes pictures (server must be running)
bun run assets:world           # the inside of the body to public/world
bun run assets:models          # Blender scripts to public/models
bun run assets:audio           # synthesiser to public/audio
```

| Folder | What is in it |
|---|---|
| `shared/` | Rules, items, the body and its walls, swimming, aiming and wire format. The server and the client both run this code |
| `server/` | Matches, fights, immune system, bots, rooms |
| `client/` | Rendering, the opening film, input, sound, screens |
| `assets-src/` | Generators for the body, the models and the sounds. Everything in the game is made by these |
| `archive/` | Earlier versions, zipped. Delete them if you do not want them |

Change weapons in `shared/items.ts`, diseases, immune cells and the fever in `shared/rules.ts`, and organs in `assets-src/world/`.
If matches are too hard or too easy, turn `BOT_HITS.people` in `shared/rules.ts`: how hard bots hit people at the start and at the end.
[docs/design.md](docs/design.md) explains the ideas and the rules behind them.

The person is built from Blender Studio's Human Base Meshes (CC0). The Rubik font is under the SIL Open Font License
(`public/fonts/OFL.txt`).
