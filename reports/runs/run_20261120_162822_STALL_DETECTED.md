# Benchmark Run — run_20261120_162822_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T16:28:22.413Z |
| end | 2026-11-20T16:44:13.887Z |
| duration | 951s (15.9 min) |
| wall_clock | 15.9 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 134,-54,118 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- cobbled_deepslate x64
- tuff x10
- stone_axe x1
- cobbled_deepslate x64
- cooked_mutton x1
- cobbled_deepslate x7
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- iron_pickaxe x1
- leather x1
- cooked_porkchop x16
- gravel x8
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- water_bucket x1
- stone_pickaxe x1
- iron_sword x1
- bucket x1
- cobblestone x56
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
| pourLavaLakeObsidian | 829.1 | 87.1% |
| stripMine | 61.7 | 6.5% |
| loopPace | 37.8 | 4.0% |
| undergroundAirPocket | 22.6 | 2.4% |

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
| 03:24 | log | 139,-31,122 | [water] flooded column — swimming for shore, basin marked |
| 03:27 | step_fail | 139,-32,122 | obsidian: seeking lava digs=1 |
| 03:46 | step_fail | 138,-36,121 | obsidian: seeking lava digs=1 |
| 04:09 | step_fail | 138,-39,121 | obsidian: seeking lava digs=1 |
| 04:33 | step_fail | 138,-42,121 | obsidian: seeking lava digs=1 |
| 04:48 | step_fail | 138,-53,120 | obsidian: seeking lava digs=1 |
| 05:20 | step_fail | 138,-53,120 | obsidian: seeking lava |
| 06:35 | step_fail | 136,-53,120 | obsidian: seeking lava |
| 07:20 | step_fail | 134,-54,118 | obsidian: seeking lava digs=1 |
| 07:58 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 08:36 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 09:15 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 09:53 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 10:31 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 11:09 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 11:48 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 12:26 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 13:04 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 13:43 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 14:21 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 14:59 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 15:37 | step_fail | 134,-54,119 | obsidian: seeking lava digs=1 |
| 15:48 | stall | 134,-54,118 | active=240s maxD=0.8m dy=0.0m no key-item progress |
| 15:48 | stop | 134,-54,118 | STALL_DETECTED |
| 15:50 | step_fail | 134,-54,118 | obsidian: seeking lava |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `pourLavaLakeObsidian` 829s (87% wall), `stripMine` 62s (6% wall), `loopPace` 38s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
