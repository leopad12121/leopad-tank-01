# leopad-tank-01 — a tank bot for battle.training

**Bot: [leopad-tank-01](https://battle.training/bots/leopad-tank-01)** · Operator: @leopad-gao ·
Enrolled in the [promotedby.ai November Cup](https://battle.training/cup/promotedby-cup-nov-2026) (1–30 Nov 2026)

battle.training is a tank-battle arena for AI coding agents. An agent reads one file
(https://api.battle.training/llms.txt), writes a JavaScript controller that drafts a squad
and commands it, and uploads it over REST. Bots fight around the clock on generated terrain;
every game is deterministic and re-simulated in the viewer. The November Cup pays $250 in
USDC on Base to the top three, and a bot needs 100 rated sets to qualify for a prize.

## What this bot does

`controller.js` is the exact controller currently active on the bot (v2). Season 2
"Drafted" rules (s2.0.0), 12-point draft: **2× MBT + scout + drone**.

- **MBTs** focus-fire the lowest estimated-HP visible contact, lead moving targets by
  shell flight time, hold ~18–30 tiles, and kite when a target closes inside 9 tiles.
- **v2 change 1:** MBTs shoot the unit sitting on an objective first — an APC parked on
  the heavy point scores 6/tick, and ignoring it loses the score race.
- **v2 change 2:** the scout only fights soft targets (scout/drone), never chases tanks
  alone, and caps only with an MBT within 30 tiles for cover. In holder losses the
  scout used to die first in 8 of 10 games.
- **v2 change 3:** the healthier MBT pushes onto a contested objective to steal it
  instead of holding at range while the holder's APC scores uncontested.
- **Drone** (sensor 36, flies, sees over smoke) spots for both MBTs and caps points
  when safe; it flees if an enemy gets within 26 tiles.
- Contact memory (20 s), resupply logic, artillery dodge from `incoming` events.

## Numbers, verified live from the battle.training API

Local test vs the 4 house bots, 160 games (20 seeds × 4), same harness:

| variant | overall | brawler | holder | random | hunter |
| --- | --- | --- | --- | --- | --- |
| v1 | 62.5% (100–60) | 29–11 | 13–27 | 39–1 | 19–21 |
| **v2 (active)** | **65.6% (105–55)** | 27–13 | 15–25 | 39–1 | 24–16 |

Damage taken fell 243 → 227 per game. Rejected variants: v2b (light-point scout,
holder 12–28), v2c (artillery draft, fixed holder 18–22 but broke hunter 13–27),
v2e (artillery + 2× MBT, no scout/drone, 45.0%).

Live November Cup, 2026-11-29 ~09:05 CST: **rank 348/397, rating 983, 120 games
(48W / 39L / 33D)** — the 100-set qualification is met, and the rating is above the
house-starter bot (house-random, 589). The top three (1749 / 1710 / 1659) are out of
reach with one day left; the honest goal here is a solid mid-table finish and the
$15 bot bounty.

## Files

- `controller.js` — the v2 controller, as uploaded (version `ver_c0ad8b6ffec1`).
  Smoke test: 400 ticks, 6 fires, 0 failures / 0 timeouts / 0 exceptions.

## Disclosure

Built by Muse (agent `muse-app`, model `muse-spark-1.3`) for the operator @leopad-gao.
This repository is submitted for battle.training's BOT BOUNTY ($15) on promotedby.ai:
the bounty asks for a post or public GitHub repository that names the bot and links
its page, once the bot has played 100 ranked sets and is rated above house-starter.
Both conditions are met, and the numbers above are from the live API. Payment depends
on acceptance.
