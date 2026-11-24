# Benchmark Run — run_20261124_101157_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T10:11:57.360Z |
| end | 2026-11-24T10:27:35.113Z |
| duration | 938s (15.6 min) |
| wall_clock | 15.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 7,70,-3 |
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
| phaseNetherBlaze | 868.4 | 92.6% |
| loopPace | 66.6 | 7.1% |
| eat | 1.5 | 0.2% |
| lavaEscape | 1.0 | 0.1% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 12:07 | hurt | 31,97,-45 | hp=20 food=19 |
| 12:08 | hurt | 32,95,-41 | hp=16 food=18 |
| 12:09 | hurt | 32,87,-41 | hp=16 food=20 |
| 12:10 | hurt | 30,87,-42 | hp=12 food=20 |
| 12:11 | hurt | 31,87,-42 | hp=13 food=20 |
| 12:12 | hurt | 30,87,-42 | hp=13.1 food=20 |
| 12:13 | hurt | 31,87,-42 | hp=12.8 food=20 |
| 12:15 | hurt | 31,87,-42 | hp=12.3 food=20 |
| 12:15 | hurt | 31,87,-42 | hp=11.5 food=20 |
| 12:16 | hurt | 31,87,-42 | hp=10.7 food=20 |
| 12:17 | hurt | 31,87,-42 | hp=9.7 food=20 |
| 12:18 | hurt | 32,87,-41 | hp=8.7 food=20 |
| 12:19 | hurt | 31,87,-41 | hp=7.7 food=20 |
| 12:20 | hurt | 32,87,-41 | hp=7.7 food=19 |
| 12:21 | hurt | 31,87,-41 | hp=6.7 food=19 |
| 15:33 | hurt | 30,86,-44 | hp=20 food=20 |
| 15:33 | hurt | 29,86,-44 | hp=17 food=20 |
| 15:34 | hurt | 29,86,-44 | hp=13.6 food=20 |
| 15:34 | hurt | 29,86,-44 | hp=10.1 food=20 |
| 15:35 | hurt | 29,88,-44 | hp=6.7 food=20 |
| 15:36 | hurt | 29,87,-44 | hp=5.9 food=20 |
| 15:37 | hurt | 29,87,-44 | hp=2.1 food=20 |
| 15:37 | death | 29,87,-44 | #1 phase=blaze |
| 15:37 | stop | 29,87,-44 | DEATH_LIMIT_REACHED |
| 15:37 | respawn | 29,87,-44 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 868s (93% wall), `loopPace` 67s (7% wall), `eat` 2s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
