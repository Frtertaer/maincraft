# Benchmark Run — run_20261110_073010_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T05:30:10.354Z |
| end | 2026-11-10T05:52:38.546Z |
| duration | 1348s (22.5 min active) |
| wall_clock | 22.5 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 451,61,65 |
| hp | 20 |
| food | 12 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- coal x4
- stick x1
- wooden_pickaxe x1
- stone_axe x1
- stone_pickaxe x1
- cobblestone x37
- spruce_log x5
- andesite x6
- stone_sword x1
- spruce_sapling x1
- dirt x11
- cobblestone x64
- cooked_beef x2

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:50 |
| stone_pickaxe | 02:40 |
| furnace | 04:08 |
| food_bank_16 | 05:31 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 04:09 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 05:31 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| burrowSmelt | 554.1 | 41.1% |
| phaseIron | 326.3 | 24.2% |
| phaseStone | 187.0 | 13.9% |
| stairwayUp | 127.5 | 9.5% |
| phaseWood | 48.9 | 3.6% |
| foodExpeditionLeg | 29.1 | 2.2% |
| loopPace | 23.0 | 1.7% |
| smelt | 21.5 | 1.6% |
| checkpointDone | 16.2 | 1.2% |
| stockFood | 8.7 | 0.6% |
| sealNightHole | 5.0 | 0.4% |
| checkpointSave | 0.5 | 0.0% |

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

## Last 18 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 310,71,53 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:42 | log | 315,69,56 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:50 | milestone | 312,71,58 | crafting_table |
| 00:52 | phase | 312,71,58 | wood -> stone |
| 00:54 | log | 312,71,58 | MILESTONE WOOD_TOOLS phase=stone inv={"log":1,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:17 | log | 313,63,66 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":4,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 02:40 | milestone | 313,63,66 | stone_pickaxe |
| 04:08 | milestone | 313,63,66 | furnace |
| 04:09 | phase | 313,63,66 | stone -> iron |
| 04:09 | split | 313,63,66 | SPLIT_1 passed 04:09 |
| 04:11 | log | 313,64,65 | MILESTONE STONE_TOOLS phase=iron inv={"log":0,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 05:31 | milestone | 437,71,46 | food_bank_16 |
| 05:31 | split | 437,71,46 | SPLIT_2 passed 05:31 |
| 05:31 | checkpoint | 437,71,46 | save-all -> split2_ready_for_iron |
| 05:37 | checkpoint_done | 436,72,42 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 18:38 | night_wait_end | 443,55,61 | first sealed night over — split clocks restarted |
| 22:27 | stall | 451,61,65 | active=240s maxD=7.1m no key-item progress |
| 22:27 | stop | 451,61,65 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `burrowSmelt` 554s (41% wall), `phaseIron` 326s (24% wall), `phaseStone` 187s (14% wall)
- SWE root cause (engineer notes): _to be filled in after review_
