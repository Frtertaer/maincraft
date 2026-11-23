# Benchmark Run — run_20261120_231900_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T23:19:00.608Z |
| end | 2026-11-20T23:23:01.275Z |
| duration | 241s (4.0 min) |
| wall_clock | 4.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 95,-46,121 |
| hp | 20 |
| food | 20 |
| food_bank | 110 (cooked 110) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- obsidian x4
- diamond x1
- gravel x8
- stone_pickaxe x1
- stone_axe x1
- bucket x1
- cooked_mutton x1
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- arrow x2
- iron_pickaxe x1
- leather x1
- cobbled_deepslate x64
- coal x5
- bone x1
- flint x1
- oak_log x2
- stone_sword x1
- cobbled_deepslate x64
- cooked_porkchop x13
- stick x1
- iron_sword x1
- bucket x1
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 240.4 | 99.9% |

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
| 00:00 | milestone | 95,-46,121 | shield |
| 00:00 | milestone | 95,-46,121 | bucket |
| 00:00 | milestone | 95,-46,121 | iron_pickaxe |
| 00:00 | split | 95,-46,121 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 95,-46,121 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 95,-46,121 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | checkpoint_skip | 95,-46,121 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 95,-46,121 | existing split4_diamond_pick kept |
| 00:15 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 00:30 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 00:45 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 01:01 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 01:17 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 01:32 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 01:48 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 02:04 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 02:20 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 02:36 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 02:52 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 03:08 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 03:24 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 03:39 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 03:55 | step_fail | 95,-46,121 | obsidian: dry sheet |
| 04:00 | stall | 95,-46,121 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 04:00 | stop | 95,-46,121 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 240s (100% wall)
- SWE root cause (engineer notes): _to be filled in after review_
