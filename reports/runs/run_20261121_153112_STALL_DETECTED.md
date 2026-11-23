# Benchmark Run — run_20261121_153112_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T15:31:12.808Z |
| end | 2026-11-21T15:49:34.467Z |
| duration | 1102s (18.4 min) |
| wall_clock | 18.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | -33,73,-11 |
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
- flint_and_steel x1
- crafting_table x2
- wheat_seeds x1
- gold_nugget x5
- iron_ingot x1
- cooked_porkchop x15
- iron_pickaxe x1
- leather x1
- birch_log x6
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- basalt x64
- basalt x64
- basalt x64
- basalt x64
- iron_sword x1
- basalt x64
- diamond_pickaxe x1
- basalt x55
- blackstone x5
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:05 |
| stone_pickaxe | — |
| furnace | — |
| food_bank_16 | 00:05 |
| raw_iron | — |
| shield | 00:05 |
| bucket | 00:05 |
| iron_pickaxe | 00:05 |
| nether_portal | 00:05 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:05 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:05 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:05 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:05 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 593.3 | 53.9% |
| phaseNetherBlaze | 508.1 | 46.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 45,72,-16 | maxMs=7200s splits=6/18/30/45/35/55m stall=4m deaths<=1 |
| 00:05 | milestone | 45,72,-16 | crafting_table |
| 00:05 | milestone | 45,72,-16 | food_bank_16 |
| 00:05 | milestone | 45,72,-16 | shield |
| 00:05 | milestone | 45,72,-16 | bucket |
| 00:05 | milestone | 45,72,-16 | iron_pickaxe |
| 00:05 | milestone | 45,72,-16 | nether_portal |
| 00:05 | split | 45,72,-16 | SPLIT_1 auto-passed (nether resume) |
| 00:05 | split | 45,72,-16 | SPLIT_2 auto-passed (nether resume) |
| 00:05 | split | 45,72,-16 | SPLIT_3 auto-passed (nether resume) |
| 00:05 | split | 45,72,-16 | SPLIT_4 passed 00:05 |
| 00:05 | checkpoint_skip | 45,72,-16 | existing split3_iron_ready kept |
| 00:05 | checkpoint_skip | 45,72,-16 | existing split4_nether_entered kept |
| 00:05 | checkpoint_skip | 45,72,-16 | existing split4_diamond_pick kept |
| 05:21 | nether_progress | 46,67,-4 | tunnel work netD=13.0m |
| 06:18 | nether_progress | 41,72,2 | frontier 19m from portal |
| 06:36 | nether_progress | 41,72,21 | frontier 37m from portal |
| 07:03 | lag_spike | 31,72,32 | keepalive gap 21532ms |
| 07:03 | lag_spike | 31,72,32 | tick drift 8293ms |
| 07:10 | nether_progress | 18,72,32 | frontier 55m from portal |
| 07:26 | lag_spike | 11,72,32 | tick drift 9562ms |
| 07:50 | lag_spike | 4,72,12 | tick drift 6620ms |
| 12:20 | nether_progress | -28,72,-12 | frontier 73m from portal |
| 18:20 | stall | -33,73,-11 | active=361s maxD=5.0m dy=1.0m win=6m no key-item progress |
| 18:20 | stop | -33,73,-11 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 593s (54% wall), `phaseNetherBlaze` 508s (46% wall)
- SWE root cause (engineer notes): _to be filled in after review_
