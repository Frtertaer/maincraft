# Benchmark Run — run_20261120_040425_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T04:04:25.051Z |
| end | 2026-11-20T04:15:35.546Z |
| duration | 670s (11.2 min) |
| wall_clock | 11.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -9,77,-1 |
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
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
| raw_iron | — |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 212.7 | 31.7% |
| surfaceForAir | 132.7 | 19.8% |
| phaseWood | 103.9 | 15.5% |
| loopPace | 64.9 | 9.7% |
| stripMine | 50.4 | 7.5% |
| loopGov | 40.1 | 6.0% |
| burrowForNight | 26.4 | 3.9% |
| gotoLogSite | 26.3 | 3.9% |
| swimToLand | 6.2 | 0.9% |
| sprintAway | 4.4 | 0.7% |
| lavaEscape | 2.1 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 12 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 1 |
| phase_changes | 2 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 05:31 | hurt | 143,-59,104 | hp=20 food=18 |
| 05:31 | hurt | 143,-59,104 | hp=16 food=18 |
| 05:32 | hurt | 143,-59,104 | hp=12 food=18 |
| 05:33 | hurt | 143,-59,104 | hp=8 food=18 |
| 05:33 | hurt | 143,-59,104 | hp=4 food=18 |
| 05:33 | death | 143,-59,104 | #1 phase=portal |
| 05:33 | respawn | 143,-59,104 | phase=portal |
| 05:33 | phase | 2,73,-5 | portal -> wood |
| 05:34 | step_fail | 2,73,-5 | still in lava |
| 05:35 | log | 2,73,-5 | drop written off @143,-59,104 |
| 05:37 | hurt | 0,66,-7 | hp=20 food=20 |
| 08:11 | step_fail | -2,57,-8 | no log block nearby |
| 08:29 | hurt | -1,60,-9 | hp=20 food=18 |
| 08:30 | hurt | -1,60,-9 | hp=18 food=18 |
| 08:31 | hurt | -1,60,-9 | hp=16 food=18 |
| 08:32 | hurt | -1,60,-9 | hp=14 food=18 |
| 08:33 | hurt | -1,60,-9 | hp=13 food=18 |
| 08:34 | hurt | -1,60,-9 | hp=11 food=16 |
| 08:34 | log | -1,60,-9 | [water] flooded column — swimming for shore, basin marked |
| 08:35 | hurt | -1,60,-9 | hp=9 food=16 |
| 08:36 | hurt | -1,60,-8 | hp=7 food=16 |
| 11:09 | hurt | -92,88,154 | hp=5 food=6 |
| 11:09 | death | -92,88,154 | #2 phase=wood |
| 11:09 | stop | -92,88,154 | DEATH_LIMIT_REACHED |
| 11:09 | respawn | -92,88,154 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 213s (32% wall), `surfaceForAir` 133s (20% wall), `phaseWood` 104s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
