# Benchmark Run — run_20261112_154222_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-12T13:42:22.306Z |
| end | 2026-11-12T13:47:08.022Z |
| duration | 286s (4.8 min active) |
| wall_clock | 4.8 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 34,-33,140 |
| hp | 18 |
| food | 11 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- stick x2
- coal x56
- raw_iron x9
- oak_sapling x1
- flint x1
- raw_copper x6
- stone_pickaxe x1
- birch_planks x2
- crafting_table x2
- bucket x1
- gravel x3
- furnace x1
- lapis_lazuli x4
- cobbled_deepslate x64
- diamond x1
- iron_ingot x5
- oak_log x1
- iron_pickaxe x1
- cobblestone x64
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | — | pending at cutoff |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 239.8 | 83.9% |
| checkpointDone | 23.5 | 8.2% |
| eat | 21.6 | 7.6% |
| checkpointSave | 0.5 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 15 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 34,-15,139 | maxMs=1800s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | milestone | 34,-15,139 | crafting_table |
| 00:00 | milestone | 34,-15,139 | stone_pickaxe |
| 00:00 | milestone | 34,-15,139 | furnace |
| 00:00 | milestone | 34,-15,139 | raw_iron |
| 00:00 | milestone | 34,-15,139 | shield |
| 00:00 | milestone | 34,-15,139 | bucket |
| 00:00 | milestone | 34,-15,139 | iron_pickaxe |
| 00:00 | split | 34,-15,139 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint | 34,-15,139 | save-all -> split3_iron_ready |
| 00:01 | checkpoint_done | 34,-15,139 | /workspace/maincraft/checkpoints/split3_iron_ready |
| 00:24 | log | 34,-25,139 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":1,"cobblestone":438,"iron_ingot":5,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 00:46 | log | 34,-33,140 | MILESTONE DIAMOND_ORE phase=diamond inv={"log":1,"cobblestone":438,"iron_ingot":5,"diamond":1,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_an |
| 04:44 | stall | 34,-33,140 | active=240s maxD=2.5m dy=0.8m no key-item progress |
| 04:44 | stop | 34,-33,140 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 240s (84% wall), `checkpointDone` 24s (8% wall), `eat` 22s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
