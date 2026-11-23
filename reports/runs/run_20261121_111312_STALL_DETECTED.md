# Benchmark Run — run_20261121_111312_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T11:13:12.270Z |
| end | 2026-11-21T11:37:55.014Z |
| duration | 1483s (24.7 min) |
| wall_clock | 24.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | 9,67,20 |
| hp | 20 |
| food | 18 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x7
- oak_log x6
- cobblestone x12
- crafting_table x2
- furnace x1
- stone_sword x1
- birch_planks x10
- stone_pickaxe x1
- wooden_sword x1
- wooden_axe x1
- wooden_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:02 |
| stone_pickaxe | 00:02 |
| furnace | 20:37 |
| food_bank_16 | 00:02 |
| raw_iron | — |
| shield | 00:02 |
| bucket | 00:02 |
| iron_pickaxe | 00:02 |
| nether_portal | 00:02 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:02 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:02 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:02 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:02 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseWood | 515.8 | 34.8% |
| nightSealWait | 340.4 | 23.0% |
| phaseStone | 316.5 | 21.3% |
| phaseNetherBlaze | 153.6 | 10.4% |
| loopPace | 104.5 | 7.0% |
| sealNightHole | 36.7 | 2.5% |
| stairwayUp | 14.5 | 1.0% |
| dead | 0.6 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 3 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 03:00 | hurt | 151,30,10 | hp=10.3 food=20 |
| 03:02 | hurt | 152,32,10 | hp=7 food=20 |
| 03:02 | hurt | 152,32,10 | hp=6.4 food=20 |
| 03:03 | hurt | 152,32,9 | hp=5.6 food=20 |
| 03:04 | hurt | 152,32,9 | hp=4.8 food=20 |
| 03:05 | hurt | 152,32,10 | hp=3.9 food=20 |
| 03:06 | hurt | 152,32,10 | hp=2.9 food=20 |
| 03:07 | hurt | 152,32,10 | hp=1.9 food=20 |
| 03:08 | hurt | 152,32,9 | hp=0.9 food=20 |
| 03:08 | death | 152,32,9 | #1 phase=blaze |
| 03:08 | respawn | 152,32,9 | phase=wood |
| 03:08 | phase | -8,72,5 | blaze -> wood |
| 03:09 | log | -8,72,5 | drop written off @152,32,9 |
| 08:16 | night_wait_end | -6,69,5 | first sealed night over — split clocks restarted |
| 10:15 | log | -2,73,18 | MILESTONE WOOD_GATHER phase=wood inv={"log":5,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 10:47 | step_fail | -22,74,21 | craft pick failed: open table / inv=[birch_logx6] table=yes |
| 11:10 | log | -1,73,18 | MILESTONE WOOD_TOOLS phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_stee |
| 16:59 | log | 1,73,19 | MILESTONE WOOD_GATHER phase=wood inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 17:08 | log | 1,72,19 | MILESTONE WOOD_TOOLS phase=wood inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_stee |
| 20:33 | phase | 8,65,21 | wood -> stone |
| 20:37 | milestone | 8,65,21 | furnace |
| 21:01 | phase | 9,65,22 | stone -> iron |
| 24:38 | stall | 9,67,20 | active=240s maxD=3.1m dy=2.0m win=4m no key-item progress |
| 24:38 | stop | 9,67,20 | STALL_DETECTED |
| 24:42 | log | 9,67,20 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseWood` 516s (35% wall), `nightSealWait` 340s (23% wall), `phaseStone` 316s (21% wall)
- SWE root cause (engineer notes): _to be filled in after review_
