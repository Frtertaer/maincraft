# Benchmark Run — run_20261124_063744_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:37:44.652Z |
| end | 2026-11-24T06:45:11.146Z |
| duration | 446s (7.4 min) |
| wall_clock | 7.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 7,75,12 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 422.7 | 94.7% |
| loopPace | 23.4 | 5.2% |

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
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:41 | nether_progress | 18,49,10 | tunnel work netD=8.2m |
| 00:53 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:12 | nether_progress | -18,49,10 | frontier 36m from portal |
| 01:47 | nether_progress | -19,52,0 | tunnel work netD=10.5m |
| 02:24 | nether_progress | -19,57,-7 | tunnel work netD=8.6m |
| 03:38 | nether_progress | -19,62,-13 | tunnel work netD=8.4m |
| 05:48 | nether_progress | 7,67,-18 | tunnel work netD=26.4m |
| 06:28 | nether_progress | 15,72,-18 | tunnel work netD=8.4m |
| 07:07 | nether_progress | 15,81,-18 | tunnel work netD=9.2m |
| 07:10 | nether_progress | 15,88,-18 | frontier 55m from portal |
| 07:22 | hurt | 15,99,-18 | hp=20 food=20 |
| 07:25 | hurt | 14,74,-16 | hp=15.5 food=20 |
| 07:25 | death | 14,74,-16 | #1 phase=blaze |
| 07:25 | stop | 14,74,-16 | DEATH_LIMIT_REACHED |
| 07:25 | respawn | 14,74,-16 | phase=wood |
| 07:26 | phase | 7,75,12 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 423s (95% wall), `loopPace` 23s (5% wall)
- SWE root cause (engineer notes): _to be filled in after review_
