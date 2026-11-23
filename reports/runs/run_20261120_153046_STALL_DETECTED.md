# Benchmark Run — run_20261120_153046_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T15:30:46.277Z |
| end | 2026-11-20T16:00:21.514Z |
| duration | 1775s (29.6 min) |
| wall_clock | 29.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 136,-4,116 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- stone_pickaxe x1
- bucket x1
- cooked_mutton x1
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- water_bucket x1
- leather x1
- cooked_porkchop x16
- cobblestone x56
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- stone_axe x1
- iron_sword x1
- cobbled_deepslate x59
- iron_pickaxe x1
- diamond_pickaxe x1
- gravel x8
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:05 |
| stone_pickaxe | 00:05 |
| furnace | — |
| food_bank_16 | 00:05 |
| raw_iron | — |
| shield | 00:05 |
| bucket | 00:05 |
| iron_pickaxe | 00:05 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:05 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:05 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:05 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 1510.4 | 85.1% |
| loopPace | 257.1 | 14.5% |
| phasePortal | 5.4 | 0.3% |
| checkpointSave | 1.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 4 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 138,61,101 | maxMs=2700s splits=6/18/30/45m stall=4m deaths<=2 |
| 00:05 | milestone | 138,61,101 | crafting_table |
| 00:05 | milestone | 138,61,101 | stone_pickaxe |
| 00:05 | milestone | 138,61,101 | food_bank_16 |
| 00:05 | milestone | 138,61,101 | shield |
| 00:05 | milestone | 138,61,101 | bucket |
| 00:05 | milestone | 138,61,101 | iron_pickaxe |
| 00:05 | split | 138,61,101 | SPLIT_1 auto-passed (past stone era) |
| 00:05 | split | 138,61,101 | SPLIT_2 auto-passed (past surface prep) |
| 00:05 | split | 138,61,101 | SPLIT_3 passed 00:05 |
| 00:05 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:05 | checkpoint_skip | 138,61,101 | existing split3_iron_ready kept |
| 00:05 | checkpoint_skip | 138,61,101 | existing split3_surface_ready kept |
| 00:36 | checkpoint_skip | 139,56,101 | existing split3_iron_ready kept |
| 01:35 | log | 139,46,101 | MILESTONE DIAMOND_SHAFT phase=diamond inv={"log":8,"cobblestone":194,"iron_ingot":1,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_ |
| 19:18 | log | 136,-9,118 | STEP_CRASH crash: step budget 100s |
| 19:18 | step_fail | 136,-9,118 | crash: step budget 100s |
| 24:09 | log | 136,-3,117 | STEP_CRASH crash: step budget 100s |
| 24:09 | step_fail | 136,-3,117 | crash: step budget 100s |
| 25:01 | log | 135,1,117 | MILESTONE DIAMOND_ORE phase=diamond inv={"log":8,"cobblestone":55,"iron_ingot":1,"diamond":1,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 25:19 | phase | 136,1,117 | diamond -> portal |
| 25:30 | checkpoint | 136,1,117 | save-all -> split4_diamond_pick |
| 25:31 | checkpoint_done | 136,1,117 | /workspace/maincraft/checkpoints/split4_diamond_pick |
| 29:34 | stall | 136,-4,116 | active=241s maxD=0.0m dy=0.0m no key-item progress |
| 29:34 | stop | 136,-4,116 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseDiamond` 1510s (85% wall), `loopPace` 257s (14% wall), `phasePortal` 5s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
