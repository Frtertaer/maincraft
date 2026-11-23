# Benchmark Run — run_20261111_214615_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T19:46:15.373Z |
| end | 2026-11-11T19:50:16.259Z |
| duration | 241s (4.0 min active) |
| wall_clock | 4.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -51,36,19 |
| hp | 20 |
| food | 19 |
| food_bank | 16 (cooked 8) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- cobblestone x19
- oak_sapling x1
- chicken x4
- feather x5
- coal x34
- cooked_porkchop x1
- flint x2
- raw_copper x19
- furnace x1
- raw_iron x4
- bucket x1
- lapis_lazuli x36
- crafting_table x2
- granite x20
- diorite x12
- andesite x3
- andesite x62
- cobblestone x64
- cobblestone x64
- cobblestone x64
- torch x5
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | — |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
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
| stairwayUp | 129.0 | 53.6% |
| progressionStep | 77.0 | 32.0% |
| phaseIron | 29.5 | 12.3% |
| loopPace | 5.0 | 2.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 0 |

## Last 14 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -52,33,19 | maxMs=900s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | -52,33,19 | crafting_table |
| 00:00 | milestone | -52,33,19 | furnace |
| 00:00 | milestone | -52,33,19 | food_bank_16 |
| 00:00 | milestone | -52,33,19 | raw_iron |
| 00:00 | milestone | -52,33,19 | shield |
| 00:00 | milestone | -52,33,19 | bucket |
| 00:00 | split | -52,33,19 | SPLIT_2 passed 00:00 |
| 00:09 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 00:31 | step_fail | -52,34,19 | smelt: no furnace nearby and could not place one |
| 02:51 | log | -51,35,19 | STEP_CRASH crash: step budget 100s |
| 02:51 | step_fail | -51,35,19 | crash: step budget 100s |
| 04:00 | stall | -51,36,19 | active=240s maxD=3.1m dy=3.0m no key-item progress |
| 04:00 | stop | -51,36,19 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 129s (54% wall), `progressionStep` 77s (32% wall), `phaseIron` 30s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
