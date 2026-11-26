# Benchmark Run — run_20261126_092445_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T09:24:45.399Z |
| end | 2026-11-26T09:40:51.497Z |
| duration | 966s (16.1 min) |
| wall_clock | 16.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 13,94,-16 |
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
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- basalt x43
- basalt x3
- iron_pickaxe x1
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
| nether_portal | 00:00 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:00 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 480.0 | 49.7% |
| loopPace | 407.0 | 42.1% |
| combat | 78.8 | 8.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | stone_pickaxe |
| 00:00 | milestone | 18,41,10 | food_bank_16 |
| 00:00 | milestone | 18,41,10 | shield |
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:36 | nether_progress | 19,49,9 | tunnel work netD=8.3m |
| 02:25 | nether_progress | 19,59,8 | frontier 18m from portal |
| 03:27 | nether_progress | 19,65,-2 | tunnel work netD=8.2m |
| 04:26 | nether_progress | 12,63,-6 | tunnel work netD=8.0m |
| 05:10 | nether_progress | 12,67,-14 | tunnel work netD=8.2m |
| 05:34 | nether_progress | 13,67,-16 | frontier 37m from portal |
| 06:33 | nether_progress | 11,76,-16 | tunnel work netD=9.2m |
| 07:45 | nether_progress | 11,89,-16 | frontier 55m from portal |
| 09:49 | nether_progress | 11,91,-16 | tunnel work netD=8.2m |
| 13:24 | lag_spike | 13,94,-16 | tick drift 5838ms |
| 16:05 | stall | 13,94,-16 | active=375s maxD=1.8m dy=0.0m win=6m no key-item progress |
| 16:05 | stop | 13,94,-16 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 480s (50% wall), `loopPace` 407s (42% wall), `combat` 79s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
