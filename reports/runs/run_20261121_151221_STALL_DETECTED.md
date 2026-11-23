# Benchmark Run — run_20261121_151221_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T15:12:21.242Z |
| end | 2026-11-21T15:26:05.566Z |
| duration | 824s (13.7 min) |
| wall_clock | 13.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 45,72,-16 |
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
- basalt x64
- blackstone x63
- wheat_seeds x1
- basalt x22
- iron_ingot x1
- cooked_porkchop x15
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- basalt x64
- cobbled_deepslate x51
- cobbled_deepslate x28
- iron_sword x1
- basalt x64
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 540.3 | 65.5% |
| loopPace | 283.8 | 34.4% |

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
| 00:00 | milestone | 18,41,10 | food_bank_16 |
| 00:00 | milestone | 18,41,10 | shield |
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:01 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:54 | nether_progress | 18,49,10 | tunnel work netD=8.2m |
| 01:11 | nether_progress | 1,49,10 | frontier 18m from portal |
| 01:30 | nether_progress | -18,49,10 | frontier 37m from portal |
| 01:46 | lag_spike | -19,49,1 | keepalive gap 20325ms |
| 01:46 | lag_spike | -19,49,1 | tick drift 6872ms |
| 02:39 | nether_progress | -19,52,-4 | tunnel work netD=14.1m |
| 03:23 | nether_progress | -19,56,-11 | tunnel work netD=8.1m |
| 04:46 | lag_spike | -16,60,-14 | keepalive gap 20474ms |
| 04:47 | lag_spike | -16,61,-14 | tick drift 6116ms |
| 05:07 | nether_progress | -16,64,-21 | tunnel work netD=8.6m |
| 06:32 | nether_progress | 12,67,-21 | tunnel work netD=28.4m |
| 13:44 | stall | 45,72,-16 | active=409s maxD=8.4m dy=0.0m win=6m no key-item progress |
| 13:44 | stop | 45,72,-16 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 540s (66% wall), `loopPace` 284s (34% wall)
- SWE root cause (engineer notes): _to be filled in after review_
