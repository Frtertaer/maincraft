# Benchmark Run — run_20261125_113521_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T11:35:21.165Z |
| end | 2026-11-25T11:39:47.867Z |
| duration | 267s (4.4 min) |
| wall_clock | 4.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 6,73,-5 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 157.5 | 59.0% |
| combat | 57.5 | 21.6% |
| loopPace | 43.3 | 16.2% |
| progressionStep | 4.7 | 1.7% |
| dead | 2.4 | 0.9% |
| eat | 1.0 | 0.4% |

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
| 00:01 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 18,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:46 | hurt | 24,41,10 | hp=20 food=20 |
| 00:46 | hurt | 23,41,11 | hp=20 food=20 |
| 03:13 | hurt | 19,43,9 | hp=20 food=20 |
| 03:13 | hurt | 18,43,9 | hp=16.4 food=20 |
| 03:15 | hurt | 18,43,9 | hp=9.1 food=20 |
| 03:59 | hurt | 18,43,8 | hp=20 food=20 |
| 04:15 | hurt | 18,42,9 | hp=20 food=17 |
| 04:17 | hurt | 20,43,9 | hp=14 food=20 |
| 04:22 | hurt | 23,43,10 | hp=15.5 food=20 |
| 04:22 | hurt | 23,41,11 | hp=12 food=20 |
| 04:23 | hurt | 23,40,12 | hp=8.1 food=20 |
| 04:25 | hurt | 23,40,12 | hp=4.2 food=20 |
| 04:25 | hurt | 23,40,12 | hp=0.4 food=20 |
| 04:25 | death | 23,40,12 | #1 phase=blaze |
| 04:25 | stop | 23,40,12 | DEATH_LIMIT_REACHED |
| 04:25 | phase | 23,40,12 | blaze -> wood |
| 04:25 | respawn | 23,40,12 | phase=wood |
| 04:26 | step_fail | 6,73,-5 | still in lava |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 157s (59% wall), `combat` 58s (22% wall), `loopPace` 43s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
