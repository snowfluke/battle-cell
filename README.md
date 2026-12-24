# Battle Cell

24 diseases fight inside one human body, and the immune system hunts all of them. It is a battle royale that runs in
the browser on phones and computers. Play solo, in duos or in squads of four. Bots fill every empty place.

## Play now

```sh
bun install
bun run share
```

`share` builds the game, starts it on this computer and prints a public link for your friends.
It needs `cloudflared` (`brew install cloudflared`). The link works until you press Ctrl+C, and it changes each time.

To play on one computer or on the same Wi-Fi, run `bun run build && bun run start` and open the address it prints.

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

## How it plays

You ride in on a mosquito and drop into a map shaped like a human body. Each organ is built from its own cells.

| Disease | Trait | Also |
|---|---|---|
| Virus | **Inject**: lunges at a target and steals its health | quick, less health |
| Bacterium | **Divide**: splits off a twin that fights for you | heals fast from tissue |
| Fungus | **Sprout**: threads hold and hurt everyone near you | tough, slower |
| Amoeba | **Engulf**: absorbs all damage for a moment, heals from it | climbs fast |
| Parasite | **New Coat**: nearly invisible, and the immune system forgets you | rides the blood much faster |
| Prion | **Misfold**: turns the nearest immune cell to your side | barely noticed |

- **Infect cells.** Hold the use button at a pink cell until it bursts, and take what spills out.
- **Stay quiet, or don't.** Fighting and infecting raise your alert. The higher it is, the further away the immune system notices you.
- **The immune system.** Neutrophils chase in numbers and leave sticky nets when they die. Macrophages are slow and swallow
  whatever they catch. B cells sit in the lymph nodes and tag you with antibodies, which shows you to every other cell.
  Killer T cells arrive once the fever is up.
- **Blood.** Arteries (red) carry you away from the heart, veins (blue) carry you back.
- **The needle.** When one spot gets too inflamed, a doctor treats it. Get out of the circle.
- **The fever** closes in and burns everyone outside it.
- **Spores.** In a team, a dead germ leaves a spore. A teammate can wake it within 40 seconds, and an enemy can break it.
- **Late friends** who open the link during a match take over a living bot, on your team if there is one.

| | Computer | Phone |
|---|---|---|
| Move, look | WASD, mouse | left thumb, drag on the right |
| Attack, throw | left button, right button or Q | buttons |
| Trait | R | green button |
| Jump, dash | Space, Shift | buttons |
| Infect, feed, wake, swap | hold E | the button that appears |
| Eat sugar to heal | F | the sugar button |
| Mark a spot | Z | open the map, tap |

## Work on it

```sh
bun run dev            # rebuilds the client on every page load
bun run check          # types, build, tests
bun scripts/sim.ts 40  # bot-only matches at full speed, to check balance
bun scripts/shot.ts out virus:phone:8,20 menu:desktop   # screenshots of real play (server must be running)
bun run assets:models  # Blender scripts to public/models
bun run assets:audio   # synthesiser to public/audio
```

| Folder | What is in it |
|---|---|
| `shared/` | Rules, items, the body, movement and wire format. The server and the client both run this code |
| `server/` | Matches, immune system, fever, traits, bots, rooms |
| `client/` | Rendering, input, sound, screens |
| `assets-src/` | Blender and audio scripts. All models and sounds are made by these |
| `archive/` | The earlier louse game, zipped. Delete it if you do not want it |

Change weapon numbers in `shared/items.ts`, diseases and immune cells in `shared/rules.ts` and the body in `shared/human.ts`.
[docs/design.md](docs/design.md) has the state tables and the networking model.

The Rubik font is under the SIL Open Font License (`public/fonts/OFL.txt`).
