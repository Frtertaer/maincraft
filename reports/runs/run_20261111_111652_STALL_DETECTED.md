# Benchmark Run — run_20261111_111652_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T09:16:52.737Z |
| end | 2026-11-11T09:24:28.436Z |
| duration | 251s (4.2 min active) |
| wall_clock | 7.6 min |
| clock_mode | active — 3.4 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 89,16,123 |
| hp | 20 |
| food | 14 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- torch x3
- cobblestone x64
- raw_iron x17
- leather x1
- feather x1
- raw_copper x6
- wooden_pickaxe x1
- flint x2
- cobblestone x19
- diorite x64
- granite x49
- furnace x2
- stone_axe x1
- cobblestone x64
- cooked_beef x2
- stone_sword x1
- diorite x15
- stone_pickaxe x1
- cobblestone x64
- gravel x11
- dirt x3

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
| lag_parked | 204.4 | 44.9% |
| stairwayUp | 131.0 | 28.8% |
| checkpointDone | 55.5 | 12.2% |
| progressionStep | 31.5 | 6.9% |
| wander | 23.1 | 5.1% |
| loopPace | 9.6 | 2.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 18 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 82,14,123 | maxMs=900s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | 82,15,123 | stone_pickaxe |
| 00:00 | milestone | 82,15,123 | furnace |
| 00:00 | milestone | 82,15,123 | food_bank_16 |
| 00:00 | milestone | 82,15,123 | raw_iron |
| 00:00 | split | 82,15,123 | SPLIT_1 passed 00:00 |
| 00:00 | split | 82,15,123 | SPLIT_2 passed 00:00 |
| 00:00 | checkpoint | 82,15,123 | save-all -> split2_ready_for_iron |
| 00:01 | checkpoint_done | 82,15,123 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 02:01 | lag_spike | 86,20,123 | tick drift 39648ms |
| 02:01 | log | 86,20,123 | connection ended: socketClosed |
| 05:29 | lag_spike | 86,20,123 | tick drift 184775ms |
| 05:29 | step_fail | 86,20,123 | wood prereq: climb blocked underground |
| 05:30 | reconnect | 86,20,123 | connection lost — attempt 1/5 |
| 05:58 | step_fail | 91,16,120 | wood prereq: no log block nearby |
| 07:34 | stall | 89,16,123 | active=240s maxD=4.9m no key-item progress |
| 07:34 | stop | 89,16,123 | STALL_DETECTED |
| 07:34 | step_fail | 89,17,123 | wood prereq: climb blocked underground |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `lag_parked` 204s (45% wall), `stairwayUp` 131s (29% wall), `checkpointDone` 56s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
