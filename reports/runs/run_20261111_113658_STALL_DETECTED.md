# Benchmark Run — run_20261111_113658_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T09:36:58.920Z |
| end | 2026-11-11T09:58:16.857Z |
| duration | 1278s (21.3 min active) |
| wall_clock | 21.3 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 109,65,125 |
| hp | 20 |
| food | 10 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- torch x3
- raw_iron x17
- leather x1
- feather x1
- raw_copper x6
- flint x3
- diorite x12
- furnace x2
- cobblestone x33
- wooden_pickaxe x1
- gravel x10
- cobblestone x64
- granite x52
- diorite x62
- stone_axe x1
- cobblestone x64
- cobblestone x64

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | 00:00 |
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
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 608.1 | 47.6% |
| burrowSmelt | 569.1 | 44.5% |
| progressionStep | 76.4 | 6.0% |
| loopPace | 12.5 | 1.0% |
| checkpointDone | 7.0 | 0.5% |
| sealNightHole | 4.0 | 0.3% |
| checkpointSave | 0.5 | 0.0% |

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
| 02:40 | hurt | 90,30,123 | hp=19 food=14 |
| 02:40 | hurt | 90,30,123 | hp=18 food=14 |
| 02:41 | hurt | 90,30,123 | hp=17 food=14 |
| 02:41 | hurt | 90,30,123 | hp=16 food=14 |
| 02:42 | hurt | 90,30,123 | hp=15 food=14 |
| 02:42 | hurt | 90,30,123 | hp=14 food=14 |
| 02:43 | hurt | 90,30,123 | hp=13 food=14 |
| 02:43 | hurt | 90,30,123 | hp=12 food=20 |
| 02:44 | hurt | 90,30,123 | hp=12 food=20 |
| 02:44 | hurt | 90,30,123 | hp=12 food=20 |
| 02:45 | hurt | 90,30,123 | hp=12 food=20 |
| 02:45 | hurt | 90,30,123 | hp=12 food=20 |
| 02:46 | hurt | 90,30,123 | hp=12 food=20 |
| 02:46 | hurt | 90,30,123 | hp=12 food=20 |
| 02:47 | hurt | 90,30,123 | hp=12 food=20 |
| 02:47 | hurt | 90,30,123 | hp=12 food=20 |
| 02:48 | hurt | 90,30,123 | hp=12 food=20 |
| 02:48 | hurt | 90,30,123 | hp=11.8 food=20 |
| 02:49 | hurt | 90,30,123 | hp=11.4 food=20 |
| 02:49 | hurt | 90,30,123 | hp=10.8 food=20 |
| 02:50 | hurt | 89,30,123 | hp=10.2 food=20 |
| 18:37 | night_wait_end | 104,58,125 | first sealed night over — split clocks restarted |
| 21:17 | stall | 109,65,125 | active=240s maxD=6.7m no key-item progress |
| 21:17 | stop | 109,65,125 | STALL_DETECTED |
| 21:17 | step_fail | 109,65,125 | wood prereq: climb blocked underground |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 608s (48% wall), `burrowSmelt` 569s (45% wall), `progressionStep` 76s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
