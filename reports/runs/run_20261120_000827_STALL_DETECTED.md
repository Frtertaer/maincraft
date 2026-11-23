# Benchmark Run — run_20261120_000827_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T00:08:27.972Z |
| end | 2026-11-20T00:23:42.195Z |
| duration | 914s (15.2 min) |
| wall_clock | 15.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 138,67,98 |
| hp | 20 |
| food | 19 |
| food_bank | 14 (cooked 14) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_surface_ready |

### Inventory (final)
- cooked_mutton x1
- cooked_porkchop x1
- leather x1
- flint_and_steel x1
- stone_pickaxe x1
- bucket x1
- stone_pickaxe x1
- stick x3
- wheat_seeds x1
- white_wool x1
- iron_ingot x1
- stone_axe x1
- water_bucket x1
- cobblestone x64
- flint x1
- crafting_table x2
- stone_sword x1
- gravel x3
- cobblestone x63
- dirt x11
- cobblestone x62
- oak_log x2
- iron_pickaxe x1
- granite x20
- birch_log x6
- granite x64
- iron_sword x1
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
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| nightSealWait | 428.8 | 46.9% |
| loopPace | 247.2 | 27.0% |
| sealNightHole | 85.4 | 9.3% |
| phaseDiamond | 60.7 | 6.6% |
| stairwayUp | 41.0 | 4.5% |
| surfaceForAir | 19.9 | 2.2% |
| burrowSmelt | 17.2 | 1.9% |
| loopGov | 5.2 | 0.6% |
| eat | 4.7 | 0.5% |
| lag_parked | 2.9 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 2 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 22 |
| step_budget_aborts | 0 |
| relocations | 3 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 12:46 | checkpoint_skip | 138,67,98 | existing split3_surface_ready kept |
| 12:54 | lag_spike | 138,67,98 | tick drift 7868ms |
| 13:09 | lag_spike | 138,67,98 | tick drift 8692ms |
| 13:24 | lag_spike | 138,67,98 | tick drift 7931ms |
| 13:24 | checkpoint_skip | 138,67,98 | existing split3_iron_ready kept |
| 13:24 | checkpoint_skip | 138,67,98 | existing split3_surface_ready kept |
| 13:41 | lag_spike | 138,67,98 | tick drift 10450ms |
| 13:47 | lag_spike | 138,67,98 | tick drift 5913ms |
| 13:56 | lag_spike | 138,67,98 | tick drift 8421ms |
| 13:57 | checkpoint_skip | 138,67,98 | existing split3_iron_ready kept |
| 13:57 | checkpoint_skip | 138,67,98 | existing split3_surface_ready kept |
| 14:03 | lag_spike | 138,67,98 | tick drift 5757ms |
| 14:11 | lag_spike | 138,67,98 | tick drift 8220ms |
| 14:26 | lag_spike | 138,67,98 | tick drift 7969ms |
| 14:32 | lag_spike | 138,67,98 | tick drift 5993ms |
| 14:33 | checkpoint_skip | 138,67,98 | existing split3_iron_ready kept |
| 14:33 | checkpoint_skip | 138,67,98 | existing split3_surface_ready kept |
| 14:42 | lag_spike | 138,67,98 | tick drift 8481ms |
| 14:49 | lag_spike | 138,67,98 | tick drift 6296ms |
| 14:58 | lag_spike | 138,67,98 | tick drift 8303ms |
| 15:04 | checkpoint_skip | 138,67,98 | existing split3_iron_ready kept |
| 15:04 | checkpoint_skip | 138,67,98 | existing split3_surface_ready kept |
| 15:12 | lag_spike | 138,67,98 | tick drift 8090ms |
| 15:13 | stall | 138,67,98 | active=291s maxD=4.2m dy=2.8m no key-item progress |
| 15:13 | stop | 138,67,98 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `nightSealWait` 429s (47% wall), `loopPace` 247s (27% wall), `sealNightHole` 85s (9% wall)
- SWE root cause (engineer notes): _to be filled in after review_
