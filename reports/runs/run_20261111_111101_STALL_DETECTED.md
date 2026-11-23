# Benchmark Run — run_20261111_111101_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T09:11:01.676Z |
| end | 2026-11-11T09:15:02.201Z |
| duration | 241s (4.0 min active) |
| wall_clock | 4.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 68,17,121 |
| hp | 20 |
| food | 14 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- cobblestone x45
- raw_iron x21
- leather x1
- feather x1
- raw_copper x6
- flint x2
- diorite x64
- granite x32
- furnace x2
- stone_sword x1
- cobblestone x64
- diorite x51
- cobblestone x64
- gravel x10
- cooked_beef x2
- dirt x4
- cobblestone x62
- stone_axe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | — |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
| raw_iron | 00:00 |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 199.7 | 83.0% |
| loopPace | 40.5 | 16.8% |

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

## Last 20 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 69,17,121 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | step_fail | 68,17,121 | wood prereq: climb blocked underground |
| 00:00 | milestone | 68,17,121 | furnace |
| 00:00 | milestone | 68,17,121 | food_bank_16 |
| 00:00 | milestone | 68,17,121 | raw_iron |
| 00:00 | split | 68,17,121 | SPLIT_2 passed 00:00 |
| 00:21 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 00:42 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 00:57 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 01:18 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 01:33 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 01:53 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 02:14 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 02:29 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 02:50 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 03:10 | step_fail | 69,17,121 | wood prereq: climb blocked underground |
| 03:32 | step_fail | 68,17,121 | wood prereq: climb blocked underground |
| 03:52 | step_fail | 68,17,121 | wood prereq: climb blocked underground |
| 04:00 | stall | 68,17,121 | active=240s maxD=0.5m no key-item progress |
| 04:00 | stop | 68,17,121 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 200s (83% wall), `loopPace` 41s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
