# Benchmark Run — run_20261117_230413_CONNECTION_LOST

## Summary
| field | value |
|---|---|
| start | 2026-11-17T23:04:13.566Z |
| end | 2026-11-17T23:08:51.546Z |
| duration | 278s (4.6 min) |
| wall_clock | 4.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **CONNECTION_LOST** |
| start_phase | wood |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -21,73,21 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stick x3
- oak_sapling x1
- wooden_sword x1
- wooden_pickaxe x1
- wooden_axe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:06 |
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
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 172.5 | 62.0% |
| phaseStone | 82.5 | 29.7% |
| phaseWood | 22.5 | 8.1% |
| lag_parked | 0.2 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 11 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -21,73,21 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:06 | milestone | -21,73,21 | crafting_table |
| 00:13 | phase | -21,73,21 | wood -> stone |
| 00:22 | log | -21,73,21 | MILESTONE WOOD_TOOLS phase=stone inv={"log":1,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:33 | log | -21,73,21 | connection ended: socketClosed |
| 00:33 | lag_spike | -21,73,21 | tick drift 10194ms |
| 01:47 | reconnect | -21,73,21 | connection lost — attempt 1/5 |
| 01:52 | reconnect | -21,73,21 | connection lost — attempt 2/5 |
| 02:07 | reconnect | -21,73,21 | connection lost — attempt 3/5 |
| 02:37 | reconnect | -21,73,21 | connection lost — attempt 4/5 |
| 03:37 | reconnect | -21,73,21 | connection lost — attempt 5/5 |

## SWE Root Cause Analysis
- Stop reason: **CONNECTION_LOST** (connection ended/kicked)
- Biggest time sinks: `loopPace` 172s (62% wall), `phaseStone` 83s (30% wall), `phaseWood` 22s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
