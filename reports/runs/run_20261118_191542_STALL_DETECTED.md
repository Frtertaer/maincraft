# Benchmark Run — run_20261118_191542_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-18T19:15:42.336Z |
| end | 2026-11-18T19:51:26.463Z |
| duration | 2144s (35.7 min) |
| wall_clock | 35.7 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | iron |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -35,79,-377 |
| hp | 20 |
| food | 18 |
| food_bank | 16 (cooked 16) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- stick x7
- flint x1
- stone_sword x1
- wooden_pickaxe x1
- spruce_log x1
- stone_pickaxe x1
- crafting_table x1
- furnace x2
- cooked_beef x2
- birch_log x4
- dirt x15
- cobblestone x10

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:39 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | 26:55 |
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
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseIron | 477.9 | 22.3% |
| nightSealWait | 359.4 | 16.8% |
| stairwayUp | 358.7 | 16.7% |
| phaseStone | 233.6 | 10.9% |
| smelt | 103.7 | 4.8% |
| phaseDiamond | 102.8 | 4.8% |
| sealNightHole | 91.4 | 4.3% |
| pillarShaftUp | 90.6 | 4.2% |
| gotoLogSite | 72.8 | 3.4% |
| burrowForNight | 69.4 | 3.2% |
| loopPace | 51.5 | 2.4% |
| stockFood | 30.8 | 1.4% |
| foodExpeditionLeg | 30.6 | 1.4% |
| burrowSmelt | 23.1 | 1.1% |
| phaseWood | 19.3 | 0.9% |
| combat | 10.0 | 0.5% |
| progressionStep | 8.0 | 0.4% |
| lag_parked | 5.1 | 0.2% |
| surfaceForAir | 3.0 | 0.1% |
| eat | 2.2 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 1 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 9 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 3 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 23:57 | log | -35,67,-8 | MILESTONE STONE_GATHER phase=iron inv={"log":2,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 24:28 | lag_spike | -34,72,-11 | tick drift 6470ms |
| 25:41 | hurt | -48,66,-41 | hp=20 food=19 |
| 26:17 | zero_hit_abort | -66,68,-111 | [2026-11-18T19:42:00.095Z] [combat] 0 hits in 10s — ignore 2478 creeper |
| 26:55 | milestone | -87,69,-125 | food_bank_16 |
| 27:01 | checkpoint_skip | -87,69,-125 | y=69 table=1 logs=0 planks=0 pick=1 blade=1 |
| 27:02 | checkpoint_skip | -87,69,-125 | y=69 table=0 logs=0 planks=0 pick=1 blade=1 |
| 27:08 | checkpoint_skip | -87,70,-125 | y=70 table=0 logs=0 planks=0 pick=1 blade=1 |
| 27:09 | checkpoint_skip | -86,70,-125 | y=70 table=1 logs=0 planks=0 pick=1 blade=1 |
| 27:13 | checkpoint_skip | -84,70,-127 | y=70 table=1 logs=1 planks=0 pick=1 blade=1 |
| 27:26 | checkpoint_skip | -88,70,-127 | y=70 table=1 logs=2 planks=0 pick=1 blade=1 |
| 27:27 | checkpoint_skip | -90,70,-127 | y=70 table=1 logs=3 planks=0 pick=1 blade=1 |
| 27:31 | checkpoint_skip | -90,70,-127 | y=70 table=1 logs=4 planks=0 pick=1 blade=1 |
| 27:35 | checkpoint_skip | -89,71,-127 | existing split2_ready_for_iron kept |
| 28:33 | lag_spike | -81,72,-188 | keepalive gap 20771ms |
| 28:33 | lag_spike | -81,72,-188 | tick drift 6315ms |
| 32:26 | lag_spike | -35,79,-377 | tick drift 9559ms |
| 32:34 | lag_spike | -35,79,-377 | keepalive gap 20517ms |
| 32:37 | lag_spike | -35,79,-377 | tick drift 10751ms |
| 33:02 | lag_spike | -35,79,-377 | tick drift 14351ms |
| 33:09 | lag_spike | -35,79,-377 | tick drift 7539ms |
| 33:10 | lag_spike | -35,79,-377 | keepalive gap 25155ms |
| 35:39 | stall | -35,79,-377 | active=240s maxD=0.0m dy=0.0m no key-item progress |
| 35:39 | stop | -35,79,-377 | STALL_DETECTED |
| 35:44 | log | -35,79,-377 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseIron` 478s (22% wall), `nightSealWait` 359s (17% wall), `stairwayUp` 359s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
