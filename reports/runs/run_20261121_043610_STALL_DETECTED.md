# Benchmark Run — run_20261121_043610_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T04:36:10.891Z |
| end | 2026-11-21T04:40:27.291Z |
| duration | 256s (4.3 min) |
| wall_clock | 4.3 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -13,48,36 |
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
- basalt x6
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 240.0 | 93.6% |
| phaseNetherBlaze | 16.1 | 6.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 23 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -13,48,46 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:03 | milestone | -13,48,46 | crafting_table |
| 00:03 | milestone | -13,48,46 | stone_pickaxe |
| 00:03 | milestone | -13,48,46 | food_bank_16 |
| 00:03 | milestone | -13,48,46 | shield |
| 00:03 | milestone | -13,48,46 | bucket |
| 00:03 | milestone | -13,48,46 | iron_pickaxe |
| 00:03 | milestone | -13,48,46 | nether_portal |
| 00:03 | split | -13,48,46 | SPLIT_1 auto-passed (nether resume) |
| 00:03 | split | -13,48,46 | SPLIT_2 auto-passed (nether resume) |
| 00:03 | split | -13,48,46 | SPLIT_3 auto-passed (nether resume) |
| 00:03 | split | -13,48,46 | SPLIT_4 passed 00:03 |
| 00:03 | checkpoint_skip | -13,48,46 | existing split3_iron_ready kept |
| 00:03 | checkpoint_skip | -13,48,46 | existing split4_nether_entered kept |
| 00:03 | checkpoint_skip | -13,48,46 | existing split4_diamond_pick kept |
| 00:32 | lag_spike | -13,48,36 | tick drift 5741ms |
| 01:29 | lag_spike | -13,48,36 | tick drift 5791ms |
| 01:56 | lag_spike | -13,48,36 | tick drift 7002ms |
| 02:24 | lag_spike | -13,48,36 | tick drift 6163ms |
| 04:02 | lag_spike | -13,48,36 | tick drift 6209ms |
| 04:15 | lag_spike | -13,48,36 | tick drift 5596ms |
| 04:15 | stall | -13,48,36 | active=244s maxD=5.9m dy=0.0m no key-item progress |
| 04:15 | stop | -13,48,36 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 240s (94% wall), `phaseNetherBlaze` 16s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
