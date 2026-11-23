# Benchmark Run — run_20261110_080209_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T06:02:09.086Z |
| end | 2026-11-10T06:12:45.758Z |
| duration | 637s (10.6 min active) |
| wall_clock | 10.6 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 587,60,82 |
| hp | 1 |
| food | 0 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- wheat_seeds x1
- cobblestone x13
- spruce_sapling x1
- dirt x6
- stick x3
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- spruce_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 01:59 |
| stone_pickaxe | 03:29 |
| furnace | 03:55 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 04:22 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 132.6 | 20.8% |
| phaseWood | 116.3 | 18.3% |
| progressionStep | 99.8 | 15.7% |
| burrowSmelt | 88.0 | 13.8% |
| stockFood | 79.7 | 12.5% |
| ensureFed | 60.5 | 9.5% |
| loopPace | 31.7 | 5.0% |
| foodExpeditionLeg | 16.0 | 2.5% |
| sealNightHole | 4.5 | 0.7% |
| sprintAway | 4.0 | 0.6% |
| phaseIron | 3.1 | 0.5% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 03:15 | log | 462,64,110 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 03:29 | milestone | 462,65,110 | stone_pickaxe |
| 03:55 | milestone | 462,65,109 | furnace |
| 04:00 | log | 462,66,109 | MILESTONE STONE_TOOLS phase=stone inv={"log":0,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 04:18 | log | 463,64,107 | MILESTONE STONE_GATHER phase=stone inv={"log":0,"cobblestone":7,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 04:22 | phase | 463,64,107 | stone -> iron |
| 04:22 | split | 463,64,107 | SPLIT_1 passed 04:22 |
| 06:11 | hurt | 526,70,64 | hp=14 food=0 |
| 06:15 | hurt | 528,68,53 | hp=13 food=0 |
| 06:19 | hurt | 532,69,54 | hp=12 food=0 |
| 06:23 | hurt | 546,70,58 | hp=11 food=0 |
| 06:27 | hurt | 553,71,59 | hp=10 food=0 |
| 06:31 | hurt | 563,70,63 | hp=9 food=0 |
| 06:35 | hurt | 573,71,66 | hp=8 food=0 |
| 06:36 | hurt | 573,68,66 | hp=7 food=0 |
| 06:39 | hurt | 581,66,72 | hp=5 food=0 |
| 06:43 | hurt | 579,66,69 | hp=4 food=0 |
| 06:47 | hurt | 579,67,70 | hp=3 food=0 |
| 06:51 | hurt | 576,67,66 | hp=2 food=0 |
| 07:37 | step_fail | 587,66,77 | scratch pig still 50m |
| 08:14 | step_fail | 597,66,83 | scratch pig still 54m |
| 08:43 | step_fail | 585,63,85 | scratch shift stuck y=63 |
| 08:59 | step_fail | 585,63,85 | scratch shift stuck y=63 |
| 10:36 | stall | 587,60,82 | active=393s maxD=19.0m no key-item progress |
| 10:36 | stop | 587,60,82 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 133s (21% wall), `phaseWood` 116s (18% wall), `progressionStep` 100s (16% wall)
- SWE root cause (engineer notes): _to be filled in after review_
