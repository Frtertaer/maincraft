# Benchmark Run — run_20261126_025504_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T02:55:04.361Z |
| end | 2026-11-26T02:55:53.310Z |
| duration | 49s (0.8 min) |
| wall_clock | 0.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | wood |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 5,72,10 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| surfaceForAir | 32.8 | 66.9% |
| swimToLand | 15.3 | 31.2% |
| dead | 0.8 | 1.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 9 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 0,56,-4 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:06 | step_fail | 1,57,-6 | step cancelled (watchdog) |
| 00:18 | log | -4,62,-7 | [water] flooded column — swimming for shore, basin marked |
| 00:47 | hurt | -2,58,-5 | hp=2.2 food=16 |
| 00:48 | hurt | -1,57,-5 | hp=0.2 food=16 |
| 00:48 | death | -1,57,-5 | #1 phase=wood |
| 00:48 | stop | -1,57,-5 | DEATH_LIMIT_REACHED |
| 00:48 | step_fail | -1,57,-5 | step cancelled (watchdog) |
| 00:48 | respawn | -1,57,-5 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `surfaceForAir` 33s (67% wall), `swimToLand` 15s (31% wall), `dead` 1s (2% wall)
- SWE root cause (engineer notes): _to be filled in after review_
