# Benchmark Run — run_20261124_085402_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T08:54:02.566Z |
| end | 2026-11-24T08:56:27.447Z |
| duration | 145s (2.4 min) |
| wall_clock | 2.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -4,78,3 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | 00:01 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:01 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 141.4 | 97.6% |
| loopPace | 3.0 | 2.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=1 |
| 00:01 | milestone | 18,41,10 | crafting_table |
| 00:01 | milestone | 18,41,10 | stone_pickaxe |
| 00:01 | milestone | 18,41,10 | food_bank_16 |
| 00:01 | milestone | 18,41,10 | shield |
| 00:01 | milestone | 18,41,10 | bucket |
| 00:01 | milestone | 18,41,10 | iron_pickaxe |
| 00:01 | milestone | 18,41,10 | nether_portal |
| 00:01 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:49 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 00:54 | nether_progress | 19,59,10 | frontier 18m from portal |
| 01:07 | nether_progress | 19,77,10 | frontier 36m from portal |
| 01:20 | nether_progress | 19,96,10 | frontier 56m from portal |
| 02:22 | nether_progress | 30,95,10 | tunnel work netD=10.1m |
| 02:24 | hurt | 30,38,10 | hp=20 food=20 |
| 02:24 | death | 30,39,10 | #1 phase=blaze |
| 02:24 | stop | 30,39,10 | DEATH_LIMIT_REACHED |
| 02:24 | respawn | 30,39,10 | phase=wood |
| 02:24 | phase | -4,78,3 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 141s (98% wall), `loopPace` 3s (2% wall)
- SWE root cause (engineer notes): _to be filled in after review_
