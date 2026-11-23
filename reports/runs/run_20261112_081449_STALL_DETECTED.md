# Benchmark Run — run_20261112_081449_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-12T06:14:49.444Z |
| end | 2026-11-12T07:24:43.311Z |
| duration | 266s (4.4 min active) |
| wall_clock | 69.9 min |
| clock_mode | active — 65.5 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | stone |
| final_phase | stone |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -37,61,-47 |
| hp | 4 |
| food | 16 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- white_wool x1
- stone_pickaxe x1
- crafting_table x2
- wooden_pickaxe x1
- stick x6
- wheat_seeds x1
- wooden_hoe x1
- stone_sword x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| lag_parked | 3928.2 | 93.7% |
| swimToLand | 186.6 | 4.5% |
| surfaceForAir | 71.0 | 1.7% |
| loopPace | 7.5 | 0.2% |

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

## Last 13 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -37,61,-44 | maxMs=720s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | -37,61,-44 | crafting_table |
| 00:00 | milestone | -37,61,-44 | stone_pickaxe |
| 00:12 | log | -37,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 01:02 | log | -37,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 66:51 | lag_spike | -36,61,-47 | tick drift 3938203ms |
| 67:02 | lag_spike | -36,60,-47 | keepalive gap 3950786ms |
| 67:20 | log | -36,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 68:09 | log | -37,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 69:03 | log | -36,62,-47 | [water] flooded column — swimming for shore, basin marked |
| 69:52 | stall | -36,62,-47 | active=240s maxD=4.2m dy=0.4m no key-item progress |
| 69:52 | stop | -36,62,-47 | STALL_DETECTED |
| 69:52 | step_fail | -36,62,-47 | step cancelled (watchdog) |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `lag_parked` 3928s (94% wall), `swimToLand` 187s (4% wall), `surfaceForAir` 71s (2% wall)
- SWE root cause (engineer notes): _to be filled in after review_
