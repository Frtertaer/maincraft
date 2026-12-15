# Route and evidence boundary

Use the supervised launcher in [the hostkit guide](../README-RU.md) for a fresh operator-free, single-player local Paper 1.21.1 Hardcore world. Never bypass it by starting the client directly. No world generation files, seed calculations, server commands or remote advisers are used by this entry point. Other historical launchers and benchmarks are not part of this trial. A start on the wrong mode, another player, chat/command attempts and death invalidate the attempt. Only the server's live dragon advancement in the End followed by its credits event can establish a clear.

`progression.js` replans from current inventory and dimension. Overworld, portal, Nether, stronghold and End skills return an observed result or retry. The guard can interrupt these tasks. `SIGHTING` records only client entities in a 35-degree half-cone up to 20 blocks away with clear geometry; no sightings do not prove an empty world.

This is not a pixels-only benchmark. Resource targeting uses client block samples filtered by raycast; movement and dig safety also inspect the loaded local collision map, including adjacent fluid, support and falling-block checks not always in sight. The pathfinder sees loaded terrain. A stricter variant would need to restrict those queries to observed/explored geometry. Unit fixtures are not successful live runs or proof for every seed.

## Next playable gates (targets, not completed milestones)

1. Verify actual ingots from the furnace and an iron pick in hand/inventory. A step reading `phase=iron` is a plan, not an upgrade.
2. Before deeper digging, test an uneventful return for supplies and resume after **eating**. Verify food in inventory, hunger recovery, then equipped armor/shield and spare sticks. A planned path or a visible animal is not a meal.
3. Verify diamond pick, bucket, igniter, obsidian, a lit portal, then a confirmed dimension transition. `phase=portal` alone proves none of these. Keep each milestone attached to one attempt; do not combine results from different worlds into a clear.

## Observing finite trials

Keep one supervised trial in an approved, continuously connected foreground runner with an adequate time budget. Capture its final wait status. The runner records a pulse every ten seconds and writes a durable event log per trial. Read it with the [recovery guide](HARDCORE-RECOVERY-RU.md). A pulse older than 35 s is stale monitoring, not evidence that the game ended. A quiet client (>75 s) with recent pulses can still be waiting on an action. No exit marker means no confirmed wait status. A result line without a wait is not an observed process exit.

Do not restart, detach, or reconnect a Hardcore player on uncertain status. Check the original foreground session first. If supervision is lost, record the run as inconclusive and keep its last **observed** step. Only start another independent fresh trial after the original has ended. For a full-length attempt use a user-approved host/session with a documented runtime long enough for the trial; frequent polling does not ensure persistence. If only short slots are available, report bounded early-game trials separately from any full attempt. The observer additionally requires matching run identity, ordered End/kill/credits evidence, a clean final proof and successful bot and harness waits for `verified_clear`; it checks consistency, not authenticity.

## 1.21.1 mining regression and reference checks

The locked client registry classifies obsidian and several ores as `incorrect_for_wooden_tool` in the material field. That tag describes a harvest restriction, not the mining tool. As a result `prismarine-block` gives 75,000 ms on bare, dry, grounded diamond-pick obsidian; the previous per-action timeout was 15,000 ms. This was reproduced in the dependency stack, not observed as a failed obsidian dig in a completed Paper attempt.

Separate static checks against the unmodified 1.21.1 software: the Mojang server archive's `data/minecraft/tags/block/mineable/pickaxe.json` lists obsidian plus the iron, diamond and copper ores; `needs_diamond_tool.json` lists obsidian. Paper 1.21.1 build 133's `Blocks.OBSIDIAN`, `Tiers.DIAMOND`, `PickaxeItem` and `BlockBehaviour.getDestroyProgress` give hardness 50, speed 8 and correct-tool denominator 30. Unenchanted, dry, grounded and without effects: ceil(50 × 30 / 8) = 188 ticks, or 9,400 ms at 20 TPS. These checks do not require a live world.

`hardcore-mining.js` uses the ordinary client tags event and a per-action copy only for the affected 1.21.1 blocks that the server marks as pickaxe-mineable. It leaves tier, hardness, movement, effects, Mineflayer's native digging lifecycle and server authority intact. Without a tag it preserves the dependency estimate, allowing 5 s headroom above the estimate (15 s minimum timeout, 90 s maximum). Long/invalid estimates above the accepted range defer the action. Local predicted air alone cannot prove a resource break: require a matching server air update or a real matching inventory increase. The higher-level gather task still needs the actual item.

`node --test src/hardcore-mining.test.js` uses the installed protocol codec, raycast, tool and Mineflayer digging plugin, an in-memory wire and virtual time for the full-duration tests. It checks correct/incorrect tools, tags, timing, missing tags, matching updates and rejection of unrelated updates. An additional one-off in-memory run with the normal timer measured 9,400.66 ms from the plugin's start to finish. This validates client timing, not a successful live Paper harvest.

## Water supply regression (synthetic only)

A previous live trial had one spare ingot and an empty bucket when it crafted a diamond pick. Its next 15 reported steps continued tunnelling. The log does **not** show whether that trial passed reachable water. The following controlled comparison therefore uses a separate in-memory staircase, not a reconstruction of that world.

Under the same inventory constraint, the previous dispatcher forgot the source by the entrance and dug three more blocks immediately. The revised client records a source only from a stand it occupied with an unobstructed eye ray, level zero, and reach at most four blocks. With a bucket and insufficient obsidian, it can retrace a copy of the descent, check the source again after aiming, require an actual water-bucket inventory increase, then walk back. The hunger retreat can cancel the detour. Three blocked legs abandon it. The guard distinguishes a shorter confirmed breadcrumb path from oscillation; it does not reward a walk as a pickup.

In `src/hardcore-route.test.js`, the production dispatcher, guard, 1.21.1 shape raycasts and Mineflayer A* select Y 46 → 54 → 62 → 64 and back via 56 → 48 → 46. Movement completion and inventory transfer are simulated. No extra block break, sprint or placement is planned. Hidden, flowing, changed or unconfirmed water cannot earn the milestone. This does not claim that every mine has a nearby source, that the client has entered the Nether, or that a successful live harvest has been observed.
