# Benchmark Run — run_20261110_182350_CONNECTION_LOST

## Summary
| field | value |
|---|---|
| start | 2026-11-10T16:23:50.167Z |
| end | 2026-11-10T16:28:59.963Z |
| duration | 101s (1.7 min active) |
| wall_clock | 5.2 min |
| clock_mode | active — 3.5 min host-park excluded |
| stage | fresh |
| stop_reason | **CONNECTION_LOST** |
| start_phase | wood |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 11,71,1 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- oak_sapling x1
- oak_log x3

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | — |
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
| lag_parked | 208.9 | 67.4% |
| loopPace | 70.3 | 22.7% |
| phaseWood | 30.1 | 9.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 0 |

## Last 8 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 9,76,-1 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 03:55 | log | 11,71,1 | connection ended: socketClosed |
| 03:55 | lag_spike | 11,71,1 | tick drift 218925ms |
| 03:59 | log | 11,71,1 | STEP_CRASH crash: step budget 100s |
| 03:59 | step_fail | 11,71,1 | crash: step budget 100s |
| 04:00 | reconnect | 11,71,1 | connection lost — attempt 1/3 |
| 05:03 | reconnect | 11,71,1 | connection lost — attempt 2/3 |
| 05:06 | reconnect | 11,71,1 | connection lost — attempt 3/3 |

## SWE Root Cause Analysis
- Stop reason: **CONNECTION_LOST** (connection ended/kicked)
- Biggest time sinks: `lag_parked` 209s (67% wall), `loopPace` 70s (23% wall), `phaseWood` 30s (10% wall)
- SWE root cause (engineer notes): _to be filled in after review_
