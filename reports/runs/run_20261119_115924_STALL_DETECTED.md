# Benchmark Run — run_20261119_115924_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T11:59:24.838Z |
| end | 2026-11-19T12:29:19.754Z |
| duration | 1795s (29.9 min) |
| wall_clock | 29.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | iron |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 54,59,28 |
| hp | 20 |
| food | 10 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- cobblestone x64
- leather x1
- flint_and_steel x1
- raw_iron x2
- bucket x2
- coal x9
- furnace x1
- oak_log x6
- iron_ingot x4
- granite x15
- sand x13
- cobblestone x61
- raw_copper x6
- granite x63
- gravel x1
- dirt x5
- cobblestone x64
- cobblestone x19
- crafting_table x1
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:02 |
| stone_pickaxe | 00:02 |
| furnace | 00:02 |
| food_bank_16 | — |
| raw_iron | 00:02 |
| shield | 00:02 |
| bucket | 00:02 |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:02 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:02 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 776.1 | 43.2% |
| nightSealWait | 765.7 | 42.7% |
| burrowSmelt | 78.1 | 4.3% |
| loopPace | 71.6 | 4.0% |
| sealNightHole | 53.7 | 3.0% |
| stairwayUp | 34.2 | 1.9% |
| combat | 9.7 | 0.5% |
| wander | 4.2 | 0.2% |
| surfaceForAir | 1.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 17:48 | step_fail | 23,71,16 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 18:04 | step_fail | 24,71,17 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 18:29 | step_fail | 26,70,17 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 18:47 | step_fail | 29,69,16 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 19:06 | step_fail | 32,68,16 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 19:27 | step_fail | 36,67,15 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 19:48 | step_fail | 40,64,14 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 20:11 | step_fail | 41,64,14 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 20:27 | step_fail | 44,64,13 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 20:39 | lag_spike | 45,64,13 | tick drift 6247ms |
| 20:44 | step_fail | 46,63,12 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 21:04 | step_fail | 48,63,11 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 21:27 | step_fail | 48,63,11 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 21:52 | step_fail | 49,63,10 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 22:19 | step_fail | 50,63,12 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 22:46 | step_fail | 50,63,12 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 23:11 | step_fail | 50,63,12 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 23:37 | step_fail | 50,63,12 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 23:52 | step_fail | 52,63,11 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 24:17 | step_fail | 52,63,11 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 24:43 | step_fail | 52,63,11 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 25:03 | step_fail | 54,62,18 | iron pick: no craftable recipe for iron_pickaxe at table (missing materials?) |
| 25:20 | log | 54,60,18 | [burrow] night seal failed — not pillaring |
| 29:51 | stall | 54,59,28 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 29:51 | stop | 54,59,28 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 776s (43% wall), `nightSealWait` 766s (43% wall), `burrowSmelt` 78s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
