# Benchmark Run — run_20261110_170641_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T15:06:41.911Z |
| end | 2026-11-10T15:27:11.373Z |
| duration | 1229s (20.5 min active) |
| wall_clock | 20.5 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 134,57,104 |
| hp | 20 |
| food | 20 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- leather x1
- oak_sapling x1
- cooked_beef x2
- cobblestone x54
- oak_log x2
- stick x5
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- dirt x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:49 |
| stone_pickaxe | 02:21 |
| furnace | 03:00 |
| food_bank_16 | 06:08 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 03:28 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 06:08 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 566.1 | 46.0% |
| phaseIron | 233.3 | 19.0% |
| phaseStone | 163.8 | 13.3% |
| foodExpeditionLeg | 83.3 | 6.8% |
| phaseWood | 53.7 | 4.4% |
| stairwayUp | 37.0 | 3.0% |
| smelt | 31.0 | 2.5% |
| loopPace | 21.4 | 1.7% |
| stockFood | 17.3 | 1.4% |
| checkpointDone | 17.1 | 1.4% |
| sealNightHole | 3.5 | 0.3% |
| checkpointSave | 1.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 21 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 5,70,8 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:42 | log | 2,72,18 | MILESTONE WOOD_GATHER phase=wood inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:49 | milestone | 0,73,17 | crafting_table |
| 00:51 | phase | 0,73,17 | wood -> stone |
| 00:56 | log | 1,72,17 | MILESTONE WOOD_TOOLS phase=stone inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:17 | log | 1,67,23 | MILESTONE STONE_GATHER phase=stone inv={"log":3,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ |
| 02:21 | milestone | 1,71,18 | stone_pickaxe |
| 03:00 | milestone | 1,70,19 | furnace |
| 03:13 | log | 1,72,17 | MILESTONE STONE_TOOLS phase=stone inv={"log":2,"cobblestone":4,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 03:28 | phase | 2,69,18 | stone -> iron |
| 03:28 | split | 2,69,18 | SPLIT_1 passed 03:28 |
| 03:44 | log | 1,68,17 | MILESTONE STONE_GATHER phase=iron inv={"log":2,"cobblestone":11,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 04:20 | hurt | 64,64,39 | hp=20 food=20 |
| 06:08 | milestone | 133,66,92 | food_bank_16 |
| 06:08 | split | 133,66,92 | SPLIT_2 passed 06:08 |
| 06:08 | checkpoint | 133,66,92 | save-all -> split2_ready_for_iron |
| 06:14 | checkpoint_done | 133,66,92 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 06:33 | step_fail | 133,66,92 | Cannot read properties of null (reading 'x') |
| 18:38 | night_wait_end | 130,53,103 | first sealed night over — split clocks restarted |
| 20:28 | stall | 134,57,104 | active=240s maxD=5.3m no key-item progress |
| 20:28 | stop | 134,57,104 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 566s (46% wall), `phaseIron` 233s (19% wall), `phaseStone` 164s (13% wall)
- SWE root cause (engineer notes): _to be filled in after review_
