# Benchmark Run — run_20261119_080540_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T08:05:40.732Z |
| end | 2026-11-19T08:53:30.342Z |
| duration | 2870s (47.8 min) |
| wall_clock | 47.8 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -27,66,51 |
| hp | 20 |
| food | 17 |
| food_bank | 20 (cooked 20) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- cooked_porkchop x1
- wooden_pickaxe x1
- stick x11
- stone_sword x1
- cooked_mutton x2
- coal x5
- white_wool x1
- dirt x62
- oak_sapling x1
- stone_pickaxe x1
- dirt x18
- oak_log x2
- andesite x3
- cobblestone x6
- furnace x2

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:00 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | 41:06 |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 593.6 | 20.7% |
| phaseIron | 399.0 | 13.9% |
| nightSealWait | 336.7 | 11.7% |
| phaseDiamond | 290.0 | 10.1% |
| sealNightHole | 262.8 | 9.2% |
| burrowForNight | 199.6 | 7.0% |
| surfaceForAir | 199.4 | 6.9% |
| phaseStone | 183.1 | 6.4% |
| loopPace | 85.9 | 3.0% |
| phaseWood | 77.9 | 2.7% |
| pillarShaftUp | 75.0 | 2.6% |
| smelt | 58.4 | 2.0% |
| burrowSmelt | 57.8 | 2.0% |
| progressionStep | 29.0 | 1.0% |
| stockFood | 16.6 | 0.6% |
| sprintAway | 4.0 | 0.1% |
| rescuePocket | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 15 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 3 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 42:05 | checkpoint_skip | -27,74,45 | y=74 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:10 | checkpoint_skip | -27,75,45 | y=75 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:10 | checkpoint_skip | -27,74,45 | y=74 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:15 | checkpoint_skip | -27,73,46 | y=73 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:19 | checkpoint_skip | -27,74,46 | y=74 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:28 | checkpoint_skip | -27,73,47 | y=73 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:32 | checkpoint_skip | -27,72,47 | y=72 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:37 | checkpoint_skip | -27,73,47 | y=73 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:38 | checkpoint_skip | -27,72,47 | y=72 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:49 | checkpoint_skip | -27,71,48 | y=71 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:50 | checkpoint_skip | -27,72,48 | y=72 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:50 | checkpoint_skip | -27,71,48 | y=71 table=1 logs=2 planks=0 pick=1 blade=1 |
| 42:51 | checkpoint_skip | -27,72,48 | y=72 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:08 | checkpoint_skip | -27,71,49 | y=71 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:27 | checkpoint_skip | -27,70,49 | y=70 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:28 | checkpoint_skip | -27,69,49 | y=69 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:30 | checkpoint_skip | -27,68,49 | y=68 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:37 | checkpoint_skip | -27,69,49 | y=69 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:38 | checkpoint_skip | -27,68,49 | y=68 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:45 | checkpoint_skip | -27,67,50 | y=67 table=1 logs=2 planks=0 pick=1 blade=1 |
| 43:46 | checkpoint_skip | -27,67,50 | y=67 table=0 logs=2 planks=0 pick=1 blade=1 |
| 43:50 | checkpoint_skip | -27,66,51 | y=66 table=0 logs=2 planks=0 pick=1 blade=1 |
| 47:46 | stall | -27,66,51 | active=240s maxD=1.7m dy=1.0m no key-item progress |
| 47:46 | stop | -27,66,51 | STALL_DETECTED |
| 47:49 | log | -27,66,51 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 594s (21% wall), `phaseIron` 399s (14% wall), `nightSealWait` 337s (12% wall)
- SWE root cause (engineer notes): _to be filled in after review_
