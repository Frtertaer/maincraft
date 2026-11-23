# Benchmark Run — run_20261119_145455_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T14:54:55.014Z |
| end | 2026-11-19T15:31:11.903Z |
| duration | 2177s (36.3 min) |
| wall_clock | 36.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -30,70,-6 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- oak_sapling x1
- cobblestone x1
- crafting_table x1
- dirt x6
- gravel x12
- flint x1
- stick x7
- wooden_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | 00:03 |
| furnace | 00:03 |
| food_bank_16 | 02:04 |
| raw_iron | — |
| shield | 00:03 |
| bucket | 00:03 |
| iron_pickaxe | 00:03 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:03 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:03 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:03 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 662.2 | 30.4% |
| sealNightHole | 241.5 | 11.1% |
| nightSealWait | 212.8 | 9.8% |
| surfaceForAir | 170.9 | 7.8% |
| swimToLand | 169.5 | 7.8% |
| checkpointDone | 109.0 | 5.0% |
| stairwayUp | 102.0 | 4.7% |
| phaseIron | 98.4 | 4.5% |
| stockFood | 71.8 | 3.3% |
| checkpointSave | 66.1 | 3.0% |
| phaseStone | 63.3 | 2.9% |
| loopPace | 61.5 | 2.8% |
| smelt | 50.9 | 2.3% |
| lag_parked | 34.3 | 1.6% |
| burrowSmelt | 20.4 | 0.9% |
| stripMine | 12.0 | 0.6% |
| phaseWood | 12.0 | 0.5% |
| ensureFed | 9.0 | 0.4% |
| eat | 4.4 | 0.2% |
| loopGov | 4.3 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 16 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 8 |
| step_budget_aborts | 0 |
| relocations | 1 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 23:47 | log | 127,33,89 | [water] flooded column — swimming for shore, basin marked |
| 23:52 | log | 127,33,89 | [water] flooded column — swimming for shore, basin marked |
| 23:58 | log | 127,33,89 | [water] flooded column — swimming for shore, basin marked |
| 24:04 | log | 127,33,89 | [water] flooded column — swimming for shore, basin marked |
| 28:27 | hurt | 122,-10,88 | hp=20 food=18 |
| 28:28 | hurt | 122,-10,88 | hp=18 food=18 |
| 28:29 | hurt | 122,-10,88 | hp=16 food=18 |
| 28:30 | hurt | 122,-10,88 | hp=14 food=18 |
| 28:31 | hurt | 122,-10,88 | hp=12 food=18 |
| 28:32 | hurt | 122,-10,88 | hp=11 food=16 |
| 28:33 | hurt | 122,-10,88 | hp=9 food=16 |
| 28:34 | hurt | 122,-10,88 | hp=7 food=16 |
| 28:35 | hurt | 122,-10,86 | hp=5 food=16 |
| 28:36 | hurt | 121,-10,85 | hp=3 food=16 |
| 28:37 | hurt | 121,-10,85 | hp=1 food=16 |
| 28:37 | death | 121,-10,85 | #1 phase=diamond |
| 28:37 | log | 121,-10,85 | drop written off @121,-10,85 |
| 28:37 | respawn | 121,-10,85 | phase=diamond |
| 28:37 | phase | -10,76,-5 | diamond -> wood |
| 30:18 | hurt | -33,66,-4 | hp=20 food=20 |
| 30:26 | hurt | -34,66,-5 | hp=20 food=20 |
| 35:47 | stall | -33,67,-6 | active=240s maxD=0.6m dy=0.0m no key-item progress |
| 35:47 | stop | -33,67,-6 | STALL_DETECTED |
| 35:50 | log | -33,67,-6 | [burrow] night seal failed — not pillaring |
| 36:15 | step_fail | -30,70,-6 | stairway out of pocket |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 662s (30% wall), `sealNightHole` 242s (11% wall), `nightSealWait` 213s (10% wall)
- SWE root cause (engineer notes): _to be filled in after review_
