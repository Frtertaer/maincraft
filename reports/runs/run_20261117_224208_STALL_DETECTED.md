# Benchmark Run — run_20261117_224208_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T22:42:08.621Z |
| end | 2026-11-17T22:47:22.851Z |
| duration | 314s (5.2 min) |
| wall_clock | 5.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -3,63,5 |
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

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 190.4 | 60.6% |
| gotoLogSite | 101.8 | 32.4% |
| lag_parked | 21.8 | 6.9% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 7 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -13,65,10 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:05 | step_fail | -13,65,10 | no log block nearby |
| 00:05 | lag_spike | -13,65,10 | tick drift 5967ms |
| 00:14 | lag_spike | -13,65,10 | tick drift 7924ms |
| 00:25 | lag_spike | -12,65,10 | tick drift 10431ms |
| 00:55 | step_fail | -2,63,5 | exploring for trees (60m) |
| 01:04 | lag_spike | -2,64,5 | tick drift 7267ms |
| 01:35 | lag_spike | -2,64,5 | tick drift 5647ms |
| 02:09 | lag_spike | -3,63,5 | keepalive gap 30344ms |
| 02:22 | lag_spike | -3,63,5 | tick drift 31365ms |
| 02:22 | step_fail | -3,63,5 | exploring for trees (60m) |
| 02:22 | log | -3,63,5 | connection ended: socketClosed |
| 02:23 | reconnect | -3,63,5 | connection lost — attempt 1/5 |
| 02:29 | reconnect | -3,63,5 | connection lost — attempt 2/5 |
| 02:44 | reconnect | -3,63,5 | connection lost — attempt 3/5 |
| 03:14 | reconnect | -3,63,5 | connection lost — attempt 4/5 |
| 04:14 | reconnect | -3,63,5 | connection lost — attempt 5/5 |
| 04:38 | stall | -3,63,5 | active=240s maxD=9.5m dy=0.0m no key-item progress |
| 04:38 | stop | -3,63,5 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 190s (61% wall), `gotoLogSite` 102s (32% wall), `lag_parked` 22s (7% wall)
- SWE root cause (engineer notes): _to be filled in after review_
