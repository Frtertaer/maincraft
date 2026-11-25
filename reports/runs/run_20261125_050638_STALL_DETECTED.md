# Benchmark Run — run_20261125_050638_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T05:06:38.821Z |
| end | 2026-11-25T05:23:18.870Z |
| duration | 1000s (16.7 min) |
| wall_clock | 16.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 20,93,-7 |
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
- basalt x1
- wheat_seeds x1
- iron_ingot x1
- cooked_porkchop x15
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cobbled_deepslate x4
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
| loopPace | 576.3 | 57.6% |
| phaseNetherBlaze | 423.6 | 42.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 8 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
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
| 00:01 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:08 | nether_progress | 20,48,8 | tunnel work netD=8.3m |
| 01:32 | nether_progress | 20,59,8 | frontier 18m from portal |
| 02:20 | nether_progress | 20,78,8 | frontier 37m from portal |
| 03:29 | lag_spike | 20,95,8 | tick drift 6949ms |
| 05:09 | lag_spike | 20,95,8 | tick drift 6090ms |
| 05:21 | lag_spike | 20,92,8 | tick drift 6005ms |
| 08:31 | lag_spike | 20,94,8 | tick drift 6105ms |
| 09:28 | nether_progress | 20,93,16 | tunnel work netD=8.0m |
| 09:45 | lag_spike | 20,93,28 | tick drift 8445ms |
| 10:36 | lag_spike | 20,93,11 | keepalive gap 23853ms |
| 10:36 | lag_spike | 20,93,11 | tick drift 9887ms |
| 13:32 | lag_spike | 20,93,-7 | tick drift 5561ms |
| 16:39 | stall | 20,93,-7 | active=422s maxD=10.7m dy=0.0m win=6m no key-item progress |
| 16:39 | stop | 20,93,-7 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 576s (58% wall), `phaseNetherBlaze` 424s (42% wall)
- SWE root cause (engineer notes): _to be filled in after review_
