# Benchmark Run — run_20261125_091132_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T09:11:32.816Z |
| end | 2026-11-25T09:24:42.964Z |
| duration | 790s (13.2 min) |
| wall_clock | 13.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 0,97,12 |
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
- iron_pickaxe x1
- cobbled_deepslate x5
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
| crafting_table | 00:02 |
| stone_pickaxe | 00:02 |
| furnace | — |
| food_bank_16 | 00:02 |
| raw_iron | — |
| shield | 00:02 |
| bucket | 00:02 |
| iron_pickaxe | 00:02 |
| nether_portal | 00:02 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:02 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:02 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:02 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:02 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 403.6 | 51.1% |
| loopPace | 338.8 | 42.9% |
| combat | 47.6 | 6.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 5 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:02 | milestone | 18,41,10 | food_bank_16 |
| 00:02 | milestone | 18,41,10 | shield |
| 00:02 | milestone | 18,41,10 | bucket |
| 00:02 | milestone | 18,41,10 | iron_pickaxe |
| 00:02 | milestone | 18,41,10 | nether_portal |
| 00:02 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:02 | split | 18,41,10 | SPLIT_4 passed 00:02 |
| 00:02 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:02 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:45 | nether_progress | 21,48,11 | tunnel work netD=8.1m |
| 02:07 | nether_progress | 18,57,12 | tunnel work netD=8.8m |
| 02:08 | nether_progress | 18,59,12 | frontier 18m from portal |
| 02:27 | nether_progress | 18,77,12 | frontier 36m from portal |
| 03:12 | nether_progress | 18,97,12 | frontier 56m from portal |
| 05:34 | lag_spike | 18,98,12 | tick drift 5769ms |
| 06:16 | nether_progress | 26,97,12 | tunnel work netD=8.4m |
| 06:31 | lag_spike | 38,97,12 | tick drift 6238ms |
| 08:39 | lag_spike | 0,97,12 | tick drift 6033ms |
| 09:29 | lag_spike | 0,97,12 | tick drift 6449ms |
| 11:35 | lag_spike | 0,97,12 | tick drift 5681ms |
| 13:09 | stall | 0,97,12 | active=408s maxD=11.5m dy=0.0m win=6m no key-item progress |
| 13:09 | stop | 0,97,12 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 404s (51% wall), `loopPace` 339s (43% wall), `combat` 48s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
