# Benchmark Run — run_20261120_174747_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T17:47:47.956Z |
| end | 2026-11-20T17:52:40.215Z |
| duration | 292s (4.9 min) |
| wall_clock | 4.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 130,-55,116 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x10
- cobblestone x56
- stone_axe x1
- cobbled_deepslate x50
- cooked_mutton x1
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- obsidian x4
- iron_pickaxe x1
- leather x1
- cooked_porkchop x16
- cobbled_deepslate x64
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- water_bucket x1
- stone_pickaxe x1
- iron_sword x1
- bucket x1
- tuff x10
- diamond_pickaxe x1
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | — |
| food_bank_16 | 00:00 |
| raw_iron | — |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| pourLavaLakeObsidian | 271.6 | 92.9% |
| loopPace | 18.7 | 6.4% |
| checkpointSave | 1.5 | 0.5% |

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

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 133,-55,119 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:00 | milestone | 133,-55,119 | crafting_table |
| 00:00 | milestone | 133,-55,119 | stone_pickaxe |
| 00:00 | milestone | 133,-55,119 | food_bank_16 |
| 00:00 | milestone | 133,-55,119 | shield |
| 00:00 | milestone | 133,-55,119 | bucket |
| 00:00 | milestone | 133,-55,119 | iron_pickaxe |
| 00:00 | split | 133,-55,119 | SPLIT_1 auto-passed (past stone era) |
| 00:00 | split | 133,-55,119 | SPLIT_2 auto-passed (past surface prep) |
| 00:00 | split | 133,-55,119 | SPLIT_3 passed 00:00 |
| 00:00 | checkpoint_skip | 133,-55,119 | existing split3_iron_ready kept |
| 00:00 | checkpoint | 133,-55,119 | save-all -> split4_diamond_pick |
| 00:02 | checkpoint_done | 133,-55,119 | /workspace/maincraft/checkpoints/split4_diamond_pick |
| 00:05 | step_fail | 134,-55,119 | obsidian: seeking lava digs=1 |
| 00:24 | step_fail | 133,-55,119 | obsidian: seeking lava digs=1 |
| 00:42 | step_fail | 134,-55,119 | obsidian: seeking lava digs=1 |
| 01:00 | step_fail | 133,-55,119 | obsidian: seeking lava digs=1 |
| 02:39 | step_fail | 131,-55,118 | obsidian: seeking lava digs=1 |
| 02:58 | step_fail | 130,-55,118 | obsidian: seeking lava digs=1 |
| 03:16 | step_fail | 131,-55,118 | obsidian: seeking lava digs=1 |
| 03:35 | step_fail | 130,-55,118 | obsidian: seeking lava digs=1 |
| 03:53 | step_fail | 131,-55,118 | obsidian: seeking lava digs=1 |
| 04:48 | stall | 130,-55,116 | active=240s maxD=3.5m dy=0.0m no key-item progress |
| 04:48 | stop | 130,-55,116 | STALL_DETECTED |
| 04:51 | step_fail | 130,-55,116 | obsidian: seeking lava |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `pourLavaLakeObsidian` 272s (93% wall), `loopPace` 19s (6% wall), `checkpointSave` 2s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
