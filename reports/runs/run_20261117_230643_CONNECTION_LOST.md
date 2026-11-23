# Benchmark Run — run_20261117_230643_CONNECTION_LOST

## Summary
| field | value |
|---|---|
| start | 2026-11-17T23:06:43.981Z |
| end | 2026-11-17T23:27:44.858Z |
| duration | 1261s (21.0 min) |
| wall_clock | 21.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **CONNECTION_LOST** |
| start_phase | diamond |
| final_phase | dead |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -16,72,50 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- dirt x32
- crafting_table x1
- oak_log x5
- stick x6
- cobblestone x4
- wooden_pickaxe x1
- oak_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| nightSealWait | 602.5 | 47.8% |
| burrowForNight | 197.1 | 15.6% |
| lag_parked | 137.1 | 10.9% |
| sealNightHole | 132.3 | 10.5% |
| phaseWood | 88.1 | 7.0% |
| stairwayUp | 48.3 | 3.8% |
| loopPace | 22.5 | 1.8% |
| ensureFed | 9.0 | 0.7% |
| swimToLand | 8.3 | 0.7% |
| surfaceForAir | 6.0 | 0.5% |
| stashRecover | 4.0 | 0.3% |
| sprintAway | 3.9 | 0.3% |
| eat | 1.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 22 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 11:27 | lag_spike | -16,72,50 | tick drift 11313ms |
| 11:36 | lag_spike | -16,72,50 | keepalive gap 22347ms |
| 11:41 | lag_spike | -16,72,50 | tick drift 13754ms |
| 11:48 | lag_spike | -16,72,50 | tick drift 7600ms |
| 11:55 | lag_spike | -16,72,50 | tick drift 7132ms |
| 12:21 | lag_spike | -16,72,50 | tick drift 6978ms |
| 12:31 | lag_spike | -16,72,50 | tick drift 10762ms |
| 12:37 | lag_spike | -16,72,50 | tick drift 5576ms |
| 13:10 | lag_spike | -16,72,50 | tick drift 6428ms |
| 13:38 | lag_spike | -16,72,50 | tick drift 23491ms |
| 13:46 | lag_spike | -16,72,50 | keepalive gap 44412ms |
| 14:12 | log | -16,72,50 | connection ended: socketClosed |
| 14:25 | lag_spike | -16,72,50 | tick drift 46932ms |
| 15:32 | lag_spike | -16,72,50 | tick drift 17677ms |
| 16:12 | log | -16,72,50 | [burrow] night seal failed — not pillaring |
| 16:12 | reconnect | -16,72,50 | connection lost — attempt 1/5 |
| 16:20 | lag_spike | -16,72,50 | tick drift 7158ms |
| 16:41 | lag_spike | -16,72,50 | tick drift 21193ms |
| 17:38 | lag_spike | -16,72,50 | tick drift 56743ms |
| 17:51 | reconnect | -16,72,50 | connection lost — attempt 2/5 |
| 17:51 | lag_spike | -16,72,50 | tick drift 13506ms |
| 18:29 | lag_spike | -16,72,50 | tick drift 21685ms |
| 18:30 | reconnect | -16,72,50 | connection lost — attempt 3/5 |
| 19:00 | reconnect | -16,72,50 | connection lost — attempt 4/5 |
| 20:00 | reconnect | -16,72,50 | connection lost — attempt 5/5 |

## SWE Root Cause Analysis
- Stop reason: **CONNECTION_LOST** (connection ended/kicked)
- Biggest time sinks: `nightSealWait` 603s (48% wall), `burrowForNight` 197s (16% wall), `lag_parked` 137s (11% wall)
- SWE root cause (engineer notes): _to be filled in after review_
