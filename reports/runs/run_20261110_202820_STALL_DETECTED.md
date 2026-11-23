# Benchmark Run — run_20261110_202820_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-10T18:28:20.933Z |
| end | 2026-11-10T18:32:22.111Z |
| duration | 241s (4.0 min active) |
| wall_clock | 4.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | stone |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 78,51,84 |
| hp | 20 |
| food | 16 |
| food_bank | 26 (cooked 24) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- wooden_pickaxe x1
- stick x1
- chicken x1
- leather x1
- birch_log x3
- cobblestone x19
- oak_planks x1
- cooked_beef x3
- oak_log x2
- furnace x1
- dirt x43
- feather x1
- stone_sword x1
- stone_pickaxe x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | — |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | 00:00 |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:12 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseStone | 84.5 | 35.1% |
| phaseIron | 77.8 | 32.3% |
| checkpointDone | 70.0 | 29.0% |
| checkpointSave | 6.0 | 2.5% |
| loopPace | 2.5 | 1.0% |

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

## Last 12 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 87,72,82 | maxMs=1200s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | 87,72,82 | stone_pickaxe |
| 00:00 | milestone | 87,72,82 | furnace |
| 00:00 | milestone | 87,72,82 | food_bank_16 |
| 00:00 | split | 87,72,82 | SPLIT_2 passed 00:00 |
| 00:00 | checkpoint | 87,72,82 | save-all -> split2_ready_for_iron |
| 00:07 | checkpoint_done | 87,71,83 | /workspace/maincraft/checkpoints/split2_ready_for_iron |
| 01:17 | log | 88,68,88 | MILESTONE STONE_GATHER phase=stone inv={"log":5,"cobblestone":5,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 02:12 | phase | 88,66,87 | stone -> iron |
| 02:12 | split | 88,66,87 | SPLIT_1 passed 02:12 |
| 04:00 | stall | 78,51,84 | active=240s maxD=15.4m no key-item progress |
| 04:00 | stop | 78,51,84 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseStone` 85s (35% wall), `phaseIron` 78s (32% wall), `checkpointDone` 70s (29% wall)
- SWE root cause (engineer notes): _to be filled in after review_
