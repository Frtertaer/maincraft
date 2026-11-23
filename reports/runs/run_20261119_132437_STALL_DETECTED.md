# Benchmark Run — run_20261119_132437_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T13:24:37.558Z |
| end | 2026-11-19T13:46:38.749Z |
| duration | 1321s (22.0 min) |
| wall_clock | 22.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 126,38,103 |
| hp | 14 |
| food | 8 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- dirt x18
- water_bucket x1
- leather x1
- flint_and_steel x1
- oak_log x2
- bucket x1
- birch_log x6
- granite x64
- wheat_seeds x1
- cobblestone x45
- iron_ingot x1
- stick x5
- crafting_table x1
- andesite x2
- stone_pickaxe x1
- stone_sword x1
- gravel x3
- iron_pickaxe x1
- granite x22
- cobblestone x64
- cobblestone x64
- furnace x1
- cobblestone x64
- iron_sword x1
- stone_axe x1
- coal x5
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:04 |
| stone_pickaxe | 00:04 |
| furnace | 00:04 |
| food_bank_16 | — |
| raw_iron | 00:04 |
| shield | 00:04 |
| bucket | 00:04 |
| iron_pickaxe | 00:04 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:04 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:04 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:04 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| sealNightHole | 285.9 | 21.6% |
| loopPace | 240.4 | 18.2% |
| swimToLand | 200.1 | 15.1% |
| phaseDiamond | 126.1 | 9.5% |
| stockFood | 94.5 | 7.2% |
| nightSealWait | 70.3 | 5.3% |
| wander | 60.1 | 4.5% |
| stairwayUp | 46.9 | 3.5% |
| ensureFed | 43.9 | 3.3% |
| loopGov | 40.3 | 3.0% |
| smelt | 38.1 | 2.9% |
| fillWaterBucket | 23.3 | 1.8% |
| progressionStep | 22.0 | 1.7% |
| checkpointDone | 9.1 | 0.7% |
| surfaceForAir | 8.0 | 0.6% |
| burrowSmelt | 5.6 | 0.4% |
| checkpointSave | 4.2 | 0.3% |
| lag_parked | 1.8 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 2 |
| relocations | 1 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 07:44 | checkpoint_skip | 106,58,57 | existing split3_iron_ready kept |
| 08:14 | checkpoint_skip | 107,59,57 | existing split3_iron_ready kept |
| 08:15 | checkpoint_skip | 107,61,56 | existing split3_surface_ready kept |
| 08:44 | checkpoint_skip | 106,59,57 | existing split3_iron_ready kept |
| 09:02 | log | 107,57,57 | [burrow] night seal failed — not pillaring |
| 09:04 | checkpoint_skip | 107,61,57 | existing split3_surface_ready kept |
| 09:14 | checkpoint_skip | 106,58,57 | existing split3_iron_ready kept |
| 09:20 | hurt | 106,58,57 | hp=16 food=10 |
| 09:35 | checkpoint_skip | 106,64,56 | existing split3_surface_ready kept |
| 11:15 | night_wait_end | 104,63,55 | first sealed night over — split clocks restarted |
| 14:06 | log | 65,69,108 | STEP_CRASH crash: step budget 100s |
| 14:06 | step_fail | 65,69,108 | crash: step budget 100s |
| 15:09 | log | 134,63,107 | MILESTONE IRON_GEAR phase=diamond inv={"log":8,"cobblestone":189,"iron_ingot":4,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ |
| 15:14 | checkpoint | 134,63,107 | save-all -> split3_iron_ready |
| 15:16 | checkpoint_done | 134,63,107 | /workspace/maincraft/checkpoints/split3_iron_ready |
| 15:16 | checkpoint | 134,63,107 | save-all -> split3_surface_ready |
| 15:17 | checkpoint_done | 134,63,107 | /workspace/maincraft/checkpoints/split3_surface_ready |
| 15:44 | checkpoint_skip | 124,69,103 | existing split3_iron_ready kept |
| 15:47 | checkpoint_skip | 124,69,103 | existing split3_surface_ready kept |
| 16:14 | checkpoint_skip | 124,65,103 | existing split3_iron_ready kept |
| 16:17 | checkpoint_skip | 125,64,103 | existing split3_surface_ready kept |
| 16:44 | checkpoint_skip | 125,55,103 | existing split3_iron_ready kept |
| 16:55 | log | 124,52,103 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":8,"cobblestone":216,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 22:00 | stall | 126,38,103 | active=401s maxD=3.0m dy=2.0m no key-item progress |
| 22:00 | stop | 126,38,103 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `sealNightHole` 286s (22% wall), `loopPace` 240s (18% wall), `swimToLand` 200s (15% wall)
- SWE root cause (engineer notes): _to be filled in after review_
