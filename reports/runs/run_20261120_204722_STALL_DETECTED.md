# Benchmark Run — run_20261120_204722_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T20:47:22.874Z |
| end | 2026-11-20T20:55:21.550Z |
| duration | 479s (8.0 min) |
| wall_clock | 8.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | portal |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 129,-54,111 |
| hp | 20 |
| food | 20 |
| food_bank | 134 (cooked 134) |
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
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- iron_pickaxe x1
- leather x1
- cooked_porkchop x16
- cobbled_deepslate x64
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cobbled_deepslate x15
- cobbled_deepslate x63
- iron_sword x1
- bucket x1
- obsidian x3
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
| loopPace | 243.6 | 50.9% |
| phasePortal | 235.0 | 49.1% |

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
| 00:00 | run_start | 129,-54,113 | maxMs=4200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:00 | milestone | 129,-54,113 | crafting_table |
| 00:00 | milestone | 129,-54,113 | stone_pickaxe |
| 00:00 | milestone | 129,-54,113 | food_bank_16 |
| 00:00 | milestone | 129,-54,113 | shield |
| 00:00 | milestone | 129,-54,113 | bucket |
| 00:00 | milestone | 129,-54,113 | iron_pickaxe |
| 00:00 | split | 129,-54,113 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 129,-54,113 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 129,-54,113 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | checkpoint_skip | 129,-54,113 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 129,-54,113 | existing split4_diamond_pick kept |
| 07:58 | stall | 129,-54,111 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 07:58 | stop | 129,-54,111 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 244s (51% wall), `phasePortal` 235s (49% wall)
- SWE root cause (engineer notes): _to be filled in after review_
