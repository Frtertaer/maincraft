# Benchmark Run — run_20261111_174453_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T15:44:53.287Z |
| end | 2026-11-11T15:52:14.269Z |
| duration | 377s (6.3 min active) |
| wall_clock | 7.3 min |
| clock_mode | active — 1.1 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -52,33,19 |
| hp | 20 |
| food | 20 |
| food_bank | 16 (cooked 8) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- torch x5
- oak_sapling x1
- chicken x4
- feather x5
- coal x34
- cooked_porkchop x1
- flint x2
- raw_copper x19
- furnace x1
- iron_ingot x3
- raw_iron x4
- crafting_table x2
- diorite x13
- lapis_lazuli x36
- granite x21
- andesite x3
- cobblestone x19
- andesite x62
- cobblestone x64
- cobblestone x64
- cobblestone x64

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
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
| stairwayUp | 297.7 | 67.5% |
| progressionStep | 74.2 | 16.8% |
| lag_parked | 64.1 | 14.5% |
| loopPace | 4.5 | 1.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 14 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -56,15,19 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | -56,15,19 | crafting_table |
| 00:00 | milestone | -56,15,19 | stone_pickaxe |
| 00:00 | milestone | -56,15,19 | furnace |
| 00:00 | milestone | -56,15,19 | food_bank_16 |
| 00:00 | milestone | -56,15,19 | raw_iron |
| 00:00 | split | -56,15,19 | SPLIT_1 passed 00:00 |
| 00:00 | split | -56,15,19 | SPLIT_2 passed 00:00 |
| 01:04 | lag_spike | -55,19,19 | tick drift 9114ms |
| 01:04 | lag_spike | -55,19,19 | keepalive gap 22214ms |
| 03:05 | lag_spike | -54,26,19 | tick drift 74118ms |
| 03:06 | lag_spike | -54,26,19 | keepalive gap 76894ms |
| 07:19 | stall | -52,33,19 | active=240s maxD=3.1m no key-item progress |
| 07:19 | stop | -52,33,19 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 298s (68% wall), `progressionStep` 74s (17% wall), `lag_parked` 64s (15% wall)
- SWE root cause (engineer notes): _to be filled in after review_
