# Benchmark Run — run_20261124_061003_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:10:03.360Z |
| end | 2026-11-24T06:13:04.980Z |
| duration | 182s (3.0 min) |
| wall_clock | 3.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -6,77,4 |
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
| crafting_table | 00:04 |
| stone_pickaxe | 00:04 |
| furnace | — |
| food_bank_16 | 00:04 |
| raw_iron | — |
| shield | 00:04 |
| bucket | 00:04 |
| iron_pickaxe | 00:04 |
| nether_portal | 00:04 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:04 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:04 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:04 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:04 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 175.7 | 96.7% |
| loopPace | 5.4 | 3.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 24 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=2700s splits=6/18/30/45/35/55m stall=4m deaths<=1 |
| 00:04 | milestone | 18,41,10 | crafting_table |
| 00:04 | milestone | 18,41,10 | stone_pickaxe |
| 00:04 | milestone | 18,41,10 | food_bank_16 |
| 00:04 | milestone | 18,41,10 | shield |
| 00:04 | milestone | 18,41,10 | bucket |
| 00:04 | milestone | 18,41,10 | iron_pickaxe |
| 00:04 | milestone | 18,41,10 | nether_portal |
| 00:04 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:04 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:04 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:04 | split | 18,41,10 | SPLIT_4 passed 00:04 |
| 00:04 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:04 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:04 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:34 | nether_progress | 19,50,10 | tunnel work netD=9.3m |
| 01:38 | nether_progress | 19,59,10 | frontier 18m from portal |
| 01:51 | nether_progress | 19,78,10 | frontier 37m from portal |
| 02:03 | nether_progress | 19,96,10 | frontier 55m from portal |
| 02:59 | nether_progress | 30,96,10 | tunnel work netD=9.9m |
| 03:01 | hurt | 30,38,10 | hp=20 food=20 |
| 03:01 | death | 30,38,10 | #1 phase=blaze |
| 03:01 | stop | 30,38,10 | DEATH_LIMIT_REACHED |
| 03:01 | respawn | 30,38,10 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 176s (97% wall), `loopPace` 5s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
