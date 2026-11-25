# Benchmark Run — run_20261125_223255_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T22:32:55.992Z |
| end | 2026-11-25T22:39:03.273Z |
| duration | 367s (6.1 min) |
| wall_clock | 6.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 18,91,10 |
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
- cobbled_deepslate x39
- stone_pickaxe x1
- iron_sword x1
- diamond_pickaxe x1
- birch_log x6
- flint_and_steel x1
- crafting_table x2
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | 00:03 |
| furnace | — |
| food_bank_16 | 00:03 |
| raw_iron | — |
| shield | 00:03 |
| bucket | 00:03 |
| iron_pickaxe | 00:03 |
| nether_portal | 00:03 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:03 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:03 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:03 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:03 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 300.7 | 81.9% |
| phaseNetherBlaze | 66.2 | 18.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 17,90,11 | maxMs=7200s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:03 | milestone | 17,90,11 | crafting_table |
| 00:03 | milestone | 17,90,11 | stone_pickaxe |
| 00:03 | milestone | 17,90,11 | food_bank_16 |
| 00:03 | milestone | 17,90,11 | shield |
| 00:03 | milestone | 17,90,11 | bucket |
| 00:03 | milestone | 17,90,11 | iron_pickaxe |
| 00:03 | milestone | 17,90,11 | nether_portal |
| 00:03 | split | 17,90,11 | SPLIT_1 auto-passed (nether resume) |
| 00:03 | split | 17,90,11 | SPLIT_2 auto-passed (nether resume) |
| 00:03 | split | 17,90,11 | SPLIT_3 auto-passed (nether resume) |
| 00:03 | split | 17,90,11 | SPLIT_4 passed 00:03 |
| 00:03 | checkpoint_skip | 17,90,11 | existing split3_iron_ready kept |
| 00:03 | checkpoint_skip | 17,90,11 | existing split4_nether_entered kept |
| 00:03 | checkpoint_skip | 17,90,11 | existing split4_diamond_pick kept |
| 01:10 | lag_spike | 17,90,11 | tick drift 7234ms |
| 05:35 | lag_spike | 17,90,11 | tick drift 5594ms |
| 06:06 | stall | 18,90,10 | active=360s maxD=1.9m dy=0.4m win=6m no key-item progress |
| 06:06 | stop | 18,90,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 301s (82% wall), `phaseNetherBlaze` 66s (18% wall)
- SWE root cause (engineer notes): _to be filled in after review_
