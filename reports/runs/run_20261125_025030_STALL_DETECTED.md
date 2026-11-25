# Benchmark Run — run_20261125_025030_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T02:50:30.207Z |
| end | 2026-11-25T03:01:36.651Z |
| duration | 666s (11.1 min) |
| wall_clock | 11.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 18,92,16 |
| hp | 20 |
| food | 20 |
| food_bank | 112 (cooked 112) |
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
- iron_pickaxe x1
- leather x1
- coal x5
- flint x1
- oak_log x2
- stone_sword x1
- cooked_porkchop x14
- cobbled_deepslate x27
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
| loopPace | 339.2 | 50.9% |
| phaseNetherBlaze | 326.1 | 48.9% |
| lag_parked | 0.8 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 39 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 05:02 | lag_spike | 18,92,16 | keepalive gap 21025ms |
| 05:02 | lag_spike | 18,92,16 | tick drift 7991ms |
| 05:17 | lag_spike | 18,92,16 | tick drift 8831ms |
| 05:30 | lag_spike | 18,92,16 | tick drift 7078ms |
| 05:45 | lag_spike | 18,92,16 | tick drift 7645ms |
| 05:58 | lag_spike | 18,92,16 | tick drift 6669ms |
| 06:11 | lag_spike | 18,92,16 | tick drift 6924ms |
| 06:38 | lag_spike | 18,92,16 | tick drift 7543ms |
| 06:51 | lag_spike | 18,92,16 | tick drift 6933ms |
| 07:04 | lag_spike | 18,92,16 | tick drift 6748ms |
| 07:17 | lag_spike | 18,92,16 | keepalive gap 20402ms |
| 07:17 | lag_spike | 18,92,16 | tick drift 6968ms |
| 07:30 | lag_spike | 18,92,16 | tick drift 6177ms |
| 07:46 | lag_spike | 18,92,16 | tick drift 6520ms |
| 08:43 | lag_spike | 18,92,16 | tick drift 8673ms |
| 08:56 | lag_spike | 18,92,16 | tick drift 7119ms |
| 09:09 | lag_spike | 18,92,16 | tick drift 6755ms |
| 09:42 | lag_spike | 18,92,-4 | tick drift 9461ms |
| 09:52 | lag_spike | 18,92,-4 | tick drift 6468ms |
| 10:39 | lag_spike | 18,92,16 | tick drift 10841ms |
| 10:51 | lag_spike | 18,92,16 | tick drift 8913ms |
| 11:03 | lag_spike | 18,92,16 | keepalive gap 20637ms |
| 11:03 | lag_spike | 18,92,16 | tick drift 6862ms |
| 11:05 | stall | 18,92,16 | active=360s maxD=12.0m dy=0.0m win=6m no key-item progress |
| 11:05 | stop | 18,92,16 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 339s (51% wall), `phaseNetherBlaze` 326s (49% wall), `lag_parked` 1s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
