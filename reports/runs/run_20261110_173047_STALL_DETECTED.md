# Benchmark Run — run_20261110_173047_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T15:30:47.375Z |
| end | 2026-11-10T15:55:06.104Z |
| duration | 1459s (24.3 min active) |
| wall_clock | 24.3 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 17,43,54 |
| hp | 20 |
| food | 20 |
| food_bank | 34 (cooked 32) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- chicken x1
- feather x1
- cobblestone x64
- cooked_beef x2
- leather x1
- cooked_porkchop x2
- birch_log x1
- flint x2
- birch_planks x2
- crafting_table x1
- cobblestone x64
- wooden_pickaxe x1
- stone_sword x1
- stone_pickaxe x1
- furnace x1
- gravel x9
- stick x3
- cobblestone x33
- oak_log x4
- dirt x8

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:48 |
| stone_pickaxe | 02:20 |
| furnace | 02:55 |
| food_bank_16 | 04:21 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 03:26 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 04:21 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 524.2 | 35.9% |
| phaseIron | 356.9 | 24.5% |
| stairwayUp | 180.8 | 12.4% |
| phaseStone | 152.7 | 10.5% |
| phaseWood | 53.2 | 3.6% |
| progressionStep | 40.1 | 2.7% |
| smelt | 31.0 | 2.1% |
| stockFood | 28.6 | 2.0% |
| gotoLogSite | 25.8 | 1.8% |
| loopPace | 18.8 | 1.3% |
| foodExpeditionLeg | 17.4 | 1.2% |
| checkpointDone | 16.0 | 1.1% |
| sealNightHole | 7.0 | 0.5% |
| checkpointSave | 6.0 | 0.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 2 |

## Last 23 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -2,70,5 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:41 | log | -2,72,17 | MILESTONE WOOD_GATHER phase=wood inv={"log":5,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:48 | milestone | 1,72,19 | crafting_table |
| 00:51 | phase | 0,73,17 | wood -> stone |
| 00:55 | log | 1,72,17 | MILESTONE WOOD_TOOLS phase=stone inv={"log":5,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:15 | log | 1,67,23 | MILESTONE STONE_GATHER phase=stone inv={"log":5,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ |
| 02:20 | milestone | 1,71,18 | stone_pickaxe |
| 02:55 | milestone | 1,72,17 | furnace |
| 03:09 | log | 2,72,17 | MILESTONE STONE_TOOLS phase=stone inv={"log":3,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 03:26 | phase | 2,69,17 | stone -> iron |
| 03:26 | split | 2,69,17 | SPLIT_1 passed 03:26 |
| 03:33 | log | 2,69,17 | MILESTONE STONE_GATHER phase=iron inv={"log":3,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 04:21 | milestone | 71,71,62 | food_bank_16 |
| 04:21 | split | 71,71,62 | SPLIT_2 passed 04:21 |
| 04:54 | checkpoint | 71,71,62 | save-all -> split2_ready_for_iron |
| 05:01 | checkpoint_done | 71,71,62 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 06:52 | hurt | 75,67,79 | hp=20 food=19 |
| 08:05 | step_fail | 2,72,21 | wood prereq: no log block nearby |
| 18:37 | night_wait_end | 7,38,50 | first sealed night over — split clocks restarted |
| 22:37 | stall | 19,50,50 | active=240s maxD=10.4m no key-item progress |
| 22:37 | stop | 19,50,50 | STALL_DETECTED |
| 24:17 | log | 17,43,54 | STEP_CRASH crash: step budget 100s |
| 24:17 | step_fail | 17,43,54 | crash: step budget 100s |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 524s (36% wall), `phaseIron` 357s (24% wall), `stairwayUp` 181s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
