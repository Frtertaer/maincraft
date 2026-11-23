# Benchmark Run — run_20261120_135123_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T13:51:23.765Z |
| end | 2026-11-20T14:35:14.761Z |
| duration | 2631s (43.8 min) |
| wall_clock | 43.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -7,77,11 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:05 |
| stone_pickaxe | 00:05 |
| furnace | 41:10 |
| food_bank_16 | 00:05 |
| raw_iron | — |
| shield | 00:05 |
| bucket | 00:05 |
| iron_pickaxe | 00:05 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:05 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:05 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:05 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 1308.4 | 49.7% |
| burrowForNight | 676.8 | 25.7% |
| stairwayUp | 240.6 | 9.1% |
| phaseStone | 163.6 | 6.2% |
| stripMine | 122.1 | 4.6% |
| loopPace | 41.2 | 1.6% |
| phaseWood | 38.1 | 1.4% |
| swimToLand | 26.1 | 1.0% |
| surfaceForAir | 7.7 | 0.3% |
| sprintAway | 4.0 | 0.2% |
| lavaEscape | 1.0 | 0.0% |
| eat | 1.0 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 8 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 4 |
| relocations | 0 |
| phase_changes | 3 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 42:06 | hurt | 15,65,3 | hp=20 food=18 |
| 42:07 | hurt | 15,65,3 | hp=19 food=18 |
| 42:07 | hurt | 15,65,3 | hp=18 food=18 |
| 42:08 | hurt | 15,65,3 | hp=17 food=18 |
| 42:08 | hurt | 15,65,3 | hp=16 food=18 |
| 42:09 | hurt | 15,65,3 | hp=15 food=18 |
| 42:09 | hurt | 15,65,3 | hp=14 food=18 |
| 42:10 | hurt | 15,65,3 | hp=13 food=18 |
| 42:10 | hurt | 15,65,3 | hp=13 food=18 |
| 42:11 | hurt | 15,65,3 | hp=12 food=17 |
| 42:11 | hurt | 15,65,3 | hp=11 food=17 |
| 43:14 | hurt | 16,66,4 | hp=10 food=16 |
| 43:15 | hurt | 16,66,4 | hp=9 food=16 |
| 43:15 | hurt | 16,66,4 | hp=8 food=16 |
| 43:16 | hurt | 16,66,4 | hp=7 food=16 |
| 43:46 | hurt | 15,65,4 | hp=6 food=16 |
| 43:47 | hurt | 15,64,4 | hp=5 food=16 |
| 43:47 | hurt | 15,64,4 | hp=4 food=16 |
| 43:48 | hurt | 15,64,4 | hp=3 food=16 |
| 43:48 | hurt | 15,64,4 | hp=2 food=16 |
| 43:49 | hurt | 15,65,4 | hp=1 food=16 |
| 43:49 | death | 15,65,4 | #2 phase=stone |
| 43:49 | stop | 15,65,4 | DEATH_LIMIT_REACHED |
| 43:49 | respawn | 15,65,4 | phase=wood |
| 43:49 | phase | -7,77,11 | stone -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 1308s (50% wall), `burrowForNight` 677s (26% wall), `stairwayUp` 241s (9% wall)
- SWE root cause (engineer notes): _to be filled in after review_
