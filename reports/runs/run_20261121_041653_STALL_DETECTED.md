# Benchmark Run — run_20261121_041653_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T04:16:53.591Z |
| end | 2026-11-21T04:23:59.440Z |
| duration | 426s (7.1 min) |
| wall_clock | 7.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -12,48,36 |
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
| phaseNetherBlaze | 327.5 | 76.9% |
| loopPace | 98.3 | 23.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 19,41,10 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=2 |
| 00:01 | milestone | 19,41,10 | crafting_table |
| 00:01 | milestone | 19,41,10 | stone_pickaxe |
| 00:01 | milestone | 19,41,10 | food_bank_16 |
| 00:01 | milestone | 19,41,10 | shield |
| 00:01 | milestone | 19,41,10 | bucket |
| 00:01 | milestone | 19,41,10 | iron_pickaxe |
| 00:01 | milestone | 19,41,10 | nether_portal |
| 00:01 | split | 19,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 19,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 19,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 19,41,10 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 19,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 19,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 19,41,10 | existing split4_diamond_pick kept |
| 02:17 | lag_spike | 4,48,33 | tick drift 6064ms |
| 03:24 | lag_spike | -12,48,33 | tick drift 6580ms |
| 07:05 | stall | -12,48,36 | active=420s maxD=13.7m dy=0.0m no key-item progress |
| 07:05 | stop | -12,48,36 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 328s (77% wall), `loopPace` 98s (23% wall)
- SWE root cause (engineer notes): _to be filled in after review_
