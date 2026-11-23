# Benchmark Run — run_20261111_121507_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-11T10:15:07.721Z |
| end | 2026-11-11T10:24:54.889Z |
| duration | 587s (9.8 min active) |
| wall_clock | 9.8 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 77,65,87 |
| hp | 18.7 |
| food | 8 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- cobblestone x28
- birch_log x1
- dirt x13
- stick x11
- furnace x1
- stone_sword x1
- stone_pickaxe x1
- wooden_pickaxe x1
- oak_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 01:06 |
| stone_pickaxe | 02:37 |
| furnace | 03:24 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 04:10 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 179.8 | 30.6% |
| foodExpeditionLeg | 153.3 | 26.1% |
| stairwayUp | 111.0 | 18.9% |
| phaseWood | 70.6 | 12.0% |
| phaseIron | 44.8 | 7.6% |
| loopPace | 17.5 | 3.0% |
| combat | 10.0 | 1.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 17 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -1,72,9 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:59 | log | 1,72,19 | MILESTONE WOOD_GATHER phase=wood inv={"log":7,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 01:06 | milestone | 1,72,19 | crafting_table |
| 01:09 | phase | 1,72,19 | wood -> stone |
| 01:13 | log | 1,72,19 | MILESTONE WOOD_TOOLS phase=stone inv={"log":4,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 02:28 | log | 1,64,27 | MILESTONE STONE_GATHER phase=stone inv={"log":2,"cobblestone":8,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 02:37 | milestone | 1,71,20 | stone_pickaxe |
| 03:24 | milestone | 1,70,21 | furnace |
| 03:43 | log | 1,72,19 | MILESTONE STONE_TOOLS phase=stone inv={"log":1,"cobblestone":3,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_st |
| 04:10 | phase | 0,69,19 | stone -> iron |
| 04:10 | split | 0,69,19 | SPLIT_1 passed 04:10 |
| 04:18 | log | 2,69,19 | MILESTONE STONE_GATHER phase=iron inv={"log":1,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 05:19 | hurt | 52,64,23 | hp=20 food=20 |
| 06:16 | zero_hit_abort | 70,58,86 | [2026-11-11T10:21:24.138Z] [combat] 0 hits in 10s — ignore 748 creeper |
| 06:19 | hurt | 70,58,86 | hp=19.7 food=14 |
| 09:46 | stall | 77,65,87 | active=360s maxD=19.8m no key-item progress |
| 09:46 | stop | 77,65,87 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 180s (31% wall), `foodExpeditionLeg` 153s (26% wall), `stairwayUp` 111s (19% wall)
- SWE root cause (engineer notes): _to be filled in after review_
