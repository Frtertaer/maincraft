# Benchmark Run — run_20261125_200230_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T20:02:30.614Z |
| end | 2026-11-25T20:08:19.009Z |
| duration | 348s (5.8 min) |
| wall_clock | 5.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 3,63,3 |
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
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | 00:00 |
| raw_iron | — |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | 00:00 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:00 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 227.0 | 65.1% |
| loopPace | 121.1 | 34.8% |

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

## Last 24 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 18,41,10 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:00 | milestone | 18,41,10 | crafting_table |
| 00:00 | milestone | 18,41,10 | stone_pickaxe |
| 00:00 | milestone | 18,41,10 | food_bank_16 |
| 00:00 | milestone | 18,41,10 | shield |
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:04 | nether_progress | 19,49,11 | tunnel work netD=8.1m |
| 01:39 | nether_progress | 19,57,11 | tunnel work netD=8.0m |
| 01:44 | nether_progress | 19,59,11 | frontier 18m from portal |
| 02:26 | nether_progress | 19,77,11 | frontier 37m from portal |
| 05:47 | hurt | 20,41,9 | hp=20 food=20 |
| 05:48 | death | 20,41,9 | #1 phase=blaze |
| 05:48 | stop | 20,41,9 | DEATH_LIMIT_REACHED |
| 05:48 | respawn | 20,41,9 | phase=wood |
| 05:48 | phase | 3,63,3 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 227s (65% wall), `loopPace` 121s (35% wall)
- SWE root cause (engineer notes): _to be filled in after review_
