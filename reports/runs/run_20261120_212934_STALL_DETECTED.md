# Benchmark Run — run_20261120_212934_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T21:29:34.520Z |
| end | 2026-11-20T21:35:11.036Z |
| duration | 337s (5.6 min) |
| wall_clock | 5.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 127,-44,115 |
| hp | 20 |
| food | 20 |
| food_bank | 126 (cooked 126) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- stone_pickaxe x1
- stone_axe x1
- bucket x1
- cooked_mutton x1
- string x1
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- iron_pickaxe x1
- leather x1
- stone_sword x1
- bucket x1
- coal x5
- flint x1
- oak_log x2
- obsidian x3
- cooked_porkchop x15
- cobbled_deepslate x45
- cobbled_deepslate x63
- cobbled_deepslate x10
- iron_sword x1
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
| loopPace | 207.8 | 61.8% |
| phasePortal | 128.3 | 38.1% |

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

## Last 14 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 128,-45,115 | maxMs=4200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:00 | milestone | 128,-45,115 | crafting_table |
| 00:00 | milestone | 128,-45,115 | stone_pickaxe |
| 00:00 | milestone | 128,-45,115 | food_bank_16 |
| 00:00 | milestone | 128,-45,115 | shield |
| 00:00 | milestone | 128,-45,115 | bucket |
| 00:00 | milestone | 128,-45,115 | iron_pickaxe |
| 00:00 | split | 128,-45,115 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 128,-45,115 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 128,-45,115 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | checkpoint_skip | 128,-45,115 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 128,-45,115 | existing split4_diamond_pick kept |
| 05:36 | stall | 127,-44,115 | active=240s maxD=2.3m dy=0.0m no key-item progress |
| 05:36 | stop | 127,-44,115 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 208s (62% wall), `phasePortal` 128s (38% wall)
- SWE root cause (engineer notes): _to be filled in after review_
