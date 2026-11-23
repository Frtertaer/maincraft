# Benchmark Run — run_20261110_081332_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T06:13:32.642Z |
| end | 2026-11-10T06:18:18.479Z |
| duration | 286s (4.8 min active) |
| wall_clock | 4.8 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | stone |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 304,70,55 |
| hp | 20 |
| food | 14 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stick x6
- spruce_sapling x1
- spruce_log x1
- dirt x9
- wooden_pickaxe x1
- spruce_planks x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:30 |
| stone_pickaxe | — |
| furnace | — |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 201.8 | 70.6% |
| loopPace | 50.0 | 17.5% |
| phaseWood | 34.0 | 11.9% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 7 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 304,77,50 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:22 | log | 303,70,54 | MILESTONE WOOD_GATHER phase=wood inv={"log":3,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 00:30 | milestone | 303,70,54 | crafting_table |
| 00:32 | phase | 303,70,54 | wood -> stone |
| 00:37 | log | 304,71,54 | MILESTONE WOOD_TOOLS phase=stone inv={"log":0,"cobblestone":0,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 04:43 | stall | 304,70,55 | active=240s maxD=5.9m no key-item progress |
| 04:43 | stop | 304,70,55 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 202s (71% wall), `loopPace` 50s (17% wall), `phaseWood` 34s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
