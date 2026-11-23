# Benchmark Run — run_20261106_004305_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T22:43:05.689Z |
| end | 2026-11-05T22:52:16.983Z |
| duration | 551s (9.2 min active) |
| wall_clock | 9.2 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | split2 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -19,69,-266 |
| hp | 20 |
| food | 8 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- wooden_sword x1
- birch_planks x2
- crafting_table x3
- furnace x2
- stick x4
- cobblestone x33
- stone_axe x1
- oak_log x2
- stone_pickaxe x1
- stone_sword x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- wooden_axe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 02:30 |
| stone_pickaxe | 02:30 |
| furnace | 02:30 |
| food_bank_16 | — |
| raw_iron | — |
| shield | 05:08 |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:30 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 199.1 | 36.1% |
| phaseStone | 97.7 | 17.7% |
| phaseWood | 94.0 | 17.0% |
| ensureFed | 93.7 | 17.0% |
| phaseIron | 50.6 | 9.2% |
| loopPace | 16.0 | 2.9% |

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

## Last 11 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -42,76,-269 | maxMs=1200s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -42,76,-269 | RUN_STAGE=split2 — kit given via /give, earned splits pre-marked |
| 01:18 | log | -28,73,-242 | MILESTONE WOOD_GATHER phase=wood inv={"log":7,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:31 | phase | -25,76,-263 | wood -> stone |
| 01:38 | log | -25,76,-264 | MILESTONE WOOD_TOOLS phase=stone inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:16 | log | -21,55,-266 | MILESTONE STONE_GATHER phase=stone inv={"log":4,"cobblestone":1,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 03:05 | phase | -20,53,-265 | stone -> iron |
| 05:08 | milestone | -24,51,-260 | shield |
| 05:09 | log | -24,51,-260 | MILESTONE IRON_SHIELD phase=iron inv={"log":2,"cobblestone":17,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 09:10 | stall | -19,69,-266 | active=240s maxD=10.4m no key-item progress |
| 09:10 | stop | -19,69,-266 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 199s (36% wall), `phaseStone` 98s (18% wall), `phaseWood` 94s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
