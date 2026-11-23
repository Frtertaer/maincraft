# Benchmark Run — run_20261111_122914_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T10:29:14.045Z |
| end | 2026-11-11T10:55:34.747Z |
| duration | 1529s (25.5 min active) |
| wall_clock | 26.3 min |
| clock_mode | active — 0.9 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 72,50,120 |
| hp | 1 |
| food | 0 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stick x3
- oak_sapling x1
- cobblestone x8
- coal x2
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:29 |
| stone_pickaxe | 02:11 |
| furnace | 02:15 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 03:44 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | FAIL (timeout) |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 563.1 | 35.6% |
| stairwayUp | 277.0 | 17.5% |
| phaseStone | 194.1 | 12.3% |
| ensureFed | 181.4 | 11.5% |
| foodExpeditionLeg | 137.9 | 8.7% |
| progressionStep | 67.3 | 4.3% |
| lag_parked | 51.7 | 3.3% |
| loopPace | 35.9 | 2.3% |
| phaseWood | 34.6 | 2.2% |
| stockFood | 20.3 | 1.3% |
| sealNightHole | 8.5 | 0.5% |
| phaseIron | 8.0 | 0.5% |
| surfaceForAir | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 2 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 20:45 | step_fail | 71,51,126 | scratch pig still 38m |
| 21:31 | step_fail | 70,52,126 | scratch stair y=52 |
| 21:34 | step_fail | 70,51,125 | scratch stair y=51 |
| 21:37 | step_fail | 74,49,124 | scratch pig still 39m |
| 21:40 | step_fail | 76,49,120 | scratch pig still 38m |
| 21:43 | step_fail | 78,50,119 | scratch pig still 37m |
| 21:46 | step_fail | 75,49,121 | scratch pig still 38m |
| 22:50 | lag_spike | 75,49,119 | tick drift 61730ms |
| 22:50 | lag_spike | 75,49,119 | keepalive gap 64639ms |
| 22:51 | step_fail | 76,49,122 | scratch pig still 39m |
| 23:12 | step_fail | 77,50,117 | scratch stair y=50 |
| 23:15 | step_fail | 75,51,117 | scratch pig still 35m |
| 23:18 | step_fail | 75,50,118 | scratch pig still 36m |
| 23:24 | step_fail | 78,51,120 | scratch pig still 37m |
| 23:27 | step_fail | 78,50,119 | scratch pig still 38m |
| 23:30 | step_fail | 78,51,119 | scratch pig still 37m |
| 24:18 | step_fail | 76,51,115 | scratch stair y=51 |
| 24:47 | step_fail | 69,51,124 | scratch stair y=51 |
| 24:51 | step_fail | 69,52,123 | scratch pig still 36m |
| 24:54 | step_fail | 73,49,124 | scratch pig still 39m |
| 25:26 | step_fail | 70,51,125 | scratch stair y=51 |
| 25:29 | step_fail | 71,51,126 | scratch pig still 39m |
| 26:13 | step_fail | 77,50,121 | scratch stair y=50 |
| 26:19 | stall | 73,50,120 | active=240s maxD=6.7m no key-item progress |
| 26:19 | stop | 73,50,120 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 563s (36% wall), `stairwayUp` 277s (18% wall), `phaseStone` 194s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
