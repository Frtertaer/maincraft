# Benchmark Run — run_20261120_012357_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T01:23:57.979Z |
| end | 2026-11-20T01:26:28.800Z |
| duration | 151s (2.5 min) |
| wall_clock | 2.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | wood |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -4,72,4 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | — |
| furnace | — |
| food_bank_16 | 00:39 |
| raw_iron | — |
| shield | — |
| bucket | 00:37 |
| iron_pickaxe | 00:39 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:39 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:39 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowForNight | 116.2 | 77.0% |
| phaseWood | 29.3 | 19.5% |
| sprintAway | 4.0 | 2.7% |
| loopPace | 1.0 | 0.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 4 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:47 | hurt | 136,-45,131 | hp=6.8 food=17 |
| 00:47 | hurt | 136,-45,131 | hp=5.8 food=17 |
| 00:48 | hurt | 136,-45,131 | hp=4.8 food=17 |
| 00:48 | hurt | 136,-45,131 | hp=3.8 food=17 |
| 00:49 | hurt | 136,-45,131 | hp=2.8 food=17 |
| 00:49 | hurt | 136,-45,131 | hp=1.8 food=17 |
| 00:50 | hurt | 136,-45,131 | hp=0.8 food=17 |
| 00:50 | death | 136,-45,131 | #1 phase=wood |
| 00:50 | log | 136,-45,131 | [camp] zone 137,124 |
| 00:50 | respawn | 136,-45,131 | phase=portal |
| 00:50 | phase | -2,73,11 | portal -> wood |
| 01:08 | phase | -2,73,11 | wood -> portal |
| 01:09 | hurt | 139,-56,119 | hp=20 food=20 |
| 01:09 | hurt | 139,-57,119 | hp=16.8 food=20 |
| 01:09 | hurt | 139,-56,119 | hp=13.5 food=20 |
| 01:10 | hurt | 138,-56,119 | hp=10 food=20 |
| 01:10 | hurt | 138,-56,119 | hp=6.3 food=20 |
| 01:11 | hurt | 138,-56,119 | hp=2.7 food=20 |
| 01:11 | death | 138,-56,119 | #2 phase=wood |
| 01:11 | stop | 138,-56,119 | DEATH_LIMIT_REACHED |
| 01:11 | log | 138,-56,119 | [camp] zone 138,122 |
| 01:11 | respawn | 138,-56,119 | phase=portal |
| 01:11 | phase | 9,77,7 | portal -> wood |
| 02:08 | hurt | 9,71,5 | hp=20 food=20 |
| 02:29 | step_fail | -4,72,4 | no log block nearby |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `burrowForNight` 116s (77% wall), `phaseWood` 29s (19% wall), `sprintAway` 4s (3% wall)
- SWE root cause (engineer notes): _to be filled in after review_
