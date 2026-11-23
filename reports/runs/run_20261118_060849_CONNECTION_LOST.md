# Benchmark Run — run_20261118_060849_CONNECTION_LOST

## Summary
| field | value |
|---|---|
| start | 2026-11-18T06:08:49.993Z |
| end | 2026-11-18T06:48:58.430Z |
| duration | 2408s (40.1 min) |
| wall_clock | 40.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **CONNECTION_LOST** |
| start_phase | diamond |
| final_phase | dead |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 48,28,60 |
| hp | 20 |
| food | 15 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- flint_and_steel x1
- leather x1
- bucket x1
- stone_axe x1
- iron_ingot x1
- raw_iron x8
- stone_pickaxe x1
- coal x6
- gravel x2
- furnace x1
- crafting_table x1
- flint x2
- stone_sword x1
- iron_pickaxe x1
- cobblestone x64
- cobblestone x64
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:11 |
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
| lag_parked | 1077.8 | 44.8% |
| stairwayUp | 527.8 | 21.9% |
| nightSealWait | 302.1 | 12.5% |
| phaseDiamond | 229.9 | 9.5% |
| phaseIron | 186.8 | 7.8% |
| stripMine | 26.0 | 1.1% |
| burrowSmelt | 24.2 | 1.0% |
| sealNightHole | 17.8 | 0.7% |
| loopPace | 15.8 | 0.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | split | -1,11,37 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint_skip | -1,11,37 | existing split3_iron_ready kept |
| 00:03 | log | -1,11,37 | MILESTONE FLINT_STEEL phase=diamond inv={"log":0,"cobblestone":562,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_an |
| 00:11 | milestone | -2,11,37 | crafting_table |
| 03:30 | hurt | 2,24,38 | hp=20 food=17 |
| 09:41 | log | 26,52,37 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":0,"cobblestone":614,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 19:17 | night_wait_end | 35,16,60 | first sealed night over — split clocks restarted |
| 22:41 | lag_spike | 48,28,60 | tick drift 38719ms |
| 25:09 | disconnect | 48,28,60 | socket lost — stall watchdog parked |
| 25:22 | log | 48,28,60 | connection ended: socketClosed |
| 25:41 | lag_spike | 48,28,60 | tick drift 182083ms |
| 25:56 | lag_spike | 48,28,60 | tick drift 15118ms |
| 26:09 | lag_spike | 48,28,60 | tick drift 12889ms |
| 26:31 | lag_spike | 48,28,60 | tick drift 21793ms |
| 28:05 | lag_spike | 48,28,60 | tick drift 94294ms |
| 28:18 | reconnect | 48,28,60 | connection lost — attempt 1/10 |
| 28:23 | reconnect | 48,28,60 | connection lost — attempt 2/10 |
| 28:38 | reconnect | 48,28,60 | connection lost — attempt 3/10 |
| 29:08 | reconnect | 48,28,60 | connection lost — attempt 4/10 |
| 30:08 | reconnect | 48,28,60 | connection lost — attempt 5/10 |
| 31:08 | reconnect | 48,28,60 | connection lost — attempt 6/10 |
| 32:38 | reconnect | 48,28,60 | connection lost — attempt 7/10 |
| 34:08 | reconnect | 48,28,60 | connection lost — attempt 8/10 |
| 36:08 | reconnect | 48,28,60 | connection lost — attempt 9/10 |
| 38:08 | reconnect | 48,28,60 | connection lost — attempt 10/10 |

## SWE Root Cause Analysis
- Stop reason: **CONNECTION_LOST** (connection ended/kicked)
- Biggest time sinks: `lag_parked` 1078s (45% wall), `stairwayUp` 528s (22% wall), `nightSealWait` 302s (13% wall)
- SWE root cause (engineer notes): _to be filled in after review_
