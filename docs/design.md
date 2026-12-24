# Battle Cell: design

24 germs, one patient, last one (or last team) alive wins. A match takes two to four minutes.

## What makes it this game

Three sides to every fight: you, the other germs, and the body.

- **Alert** (per germ, 0 to 100) decides how far away immune cells notice you. Hits, throws, traits and infections raise it,
  quiet lowers it. An antibody tag overrides it for 7 seconds.
- **Heat** (per place, a grid over the body) is inflammation. New immune cells arrive at the hottest place, and at 100 the
  doctor's needle strikes it. Histamine puts heat, and full alert, on somebody else.
- **Host cells** are the loot boxes. Infecting one pays well and raises both numbers.

The biology is simplified but not invented: neutrophils do throw DNA nets, trypanosomes do change coats, prions do convert
other proteins, and each organ is coloured like the stain a lab uses on it.

## Room states

| State | Terminal | Leaves to | Who | Guard |
|---|---|---|---|---|
| `lobby` | no | `match` | timer (public) or room host | at least one person connected |
| `match` | no | `results` | server | one team or none left alive |
| `results` | no | `lobby` | timer, 12 s | none |
| `closed` | yes | - | server | nobody connected for 20 s, in any state |

## Fighter states (inside a match)

| State | Terminal | Leaves to | Who | Guard |
|---|---|---|---|---|
| `riding` | no | `falling` | player jumps, or the ride ends | none |
| `falling` | no | `alive` | server | touches ground, a wall or a bounce pad |
| `alive` | no | `spore` | damage takes health to 0 | a teammate is still in play |
| `alive` | no | `dead` | damage takes health to 0 | otherwise |
| `spore` | no | `alive` | teammate wakes it for 3.5 s | spore not broken |
| `spore` | no | `dead` | enemy breaks it, 40 s pass, or no teammate is left | none |
| `dead` | yes | - | - | - |

`riding` and `falling` fighters cannot be hurt. Any transition not listed throws in `setLife()`.

## Immune cells

Each belongs to the body (`team: null`) or to a germ's team (a twin, or a cell a prion turned). Everything that attacks
checks teams the same way, so a turned macrophage hunts for you and is hunted by the rest.

## Networking

The server owns the match (30 ticks/s) and sends binary snapshots (15/s). Clients predict only their own movement by running
the same `stepBody()` the server runs, then replay unacknowledged inputs on each correction. Everyone else is drawn about
130 ms in the past. Melee is checked against where the attacker saw the target (up to 330 ms back).

The body is generated from code on both sides, so `shared/human.ts` may only place things using arithmetic that is
bit-identical in every JS engine: `+ - * /`, `Math.sqrt`, `Math.imul`, and `dsin`/`dcos`.
