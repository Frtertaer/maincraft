# Benchmark Run — run_20261121_100458_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T10:04:58.622Z |
| end | 2026-11-21T10:11:05.468Z |
| duration | 367s (6.1 min) |
| wall_clock | 6.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 154,52,10 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- bucket x1
- stone_axe x1
- bucket x1
- wheat_seeds x1
- iron_ingot x1
- cooked_porkchop x15
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- iron_sword x1
- stone_pickaxe x1
- diamond_pickaxe x1
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | 00:01 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:01 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 203.9 | 55.6% |
| loopPace | 139.8 | 38.1% |
| combat | 22.9 | 6.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 2 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 154,52,10 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:01 | milestone | 154,52,10 | crafting_table |
| 00:01 | milestone | 154,52,10 | stone_pickaxe |
| 00:01 | milestone | 154,52,10 | food_bank_16 |
| 00:01 | milestone | 154,52,10 | shield |
| 00:01 | milestone | 154,52,10 | bucket |
| 00:01 | milestone | 154,52,10 | iron_pickaxe |
| 00:01 | milestone | 154,52,10 | nether_portal |
| 00:01 | split | 154,52,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 154,52,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 154,52,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 154,52,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 154,52,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 154,52,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 154,52,10 | existing split4_diamond_pick kept |
| 00:37 | zero_hit_abort | 154,52,10 | [2026-11-21T10:05:35.871Z] [combat] 0 hits in 10s — ignore 415 magma_cube |
| 02:04 | zero_hit_abort | 154,52,10 | [2026-11-21T10:07:02.768Z] [combat] 0 hits in 10s — ignore 562 magma_cube |
| 06:05 | stall | 154,52,10 | active=363s maxD=0.0m dy=0.0m win=6m no key-item progress |
| 06:05 | stop | 154,52,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 204s (56% wall), `loopPace` 140s (38% wall), `combat` 23s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
