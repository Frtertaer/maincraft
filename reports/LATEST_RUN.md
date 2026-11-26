# Benchmark Run — run_20261125_234651_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T23:46:51.054Z |
| end | 2026-11-26T00:01:30.056Z |
| duration | 879s (14.7 min) |
| wall_clock | 14.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 19,65,10 |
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
- cobbled_deepslate x30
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
| phaseNetherBlaze | 715.3 | 81.4% |
| loopPace | 163.6 | 18.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 9 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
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
| 01:00 | nether_progress | 20,49,10 | tunnel work netD=8.3m |
| 01:24 | lag_spike | 20,48,10 | tick drift 5557ms |
| 01:58 | nether_progress | 19,57,10 | tunnel work netD=8.2m |
| 02:05 | nether_progress | 19,59,10 | frontier 18m from portal |
| 02:49 | nether_progress | 44,66,10 | frontier 37m from portal |
| 03:20 | lag_spike | 57,66,10 | tick drift 6577ms |
| 04:47 | lag_spike | 37,66,10 | keepalive gap 20851ms |
| 04:47 | lag_spike | 37,66,10 | tick drift 6573ms |
| 05:15 | lag_spike | 17,66,10 | tick drift 5883ms |
| 05:37 | lag_spike | 37,66,10 | tick drift 5877ms |
| 06:28 | lag_spike | 37,66,10 | tick drift 5938ms |
| 07:20 | lag_spike | 37,66,10 | tick drift 6049ms |
| 09:13 | lag_spike | 17,66,10 | tick drift 5528ms |
| 14:38 | stall | 19,65,10 | active=702s maxD=12.5m dy=0.5m win=6m no key-item progress |
| 14:38 | stop | 19,65,10 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 715s (81% wall), `loopPace` 164s (19% wall)
- SWE root cause (engineer notes): _to be filled in after review_
