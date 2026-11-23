# Benchmark Run — run_20261117_170433_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-17T17:04:33.159Z |
| end | 2026-11-17T17:52:59.818Z |
| duration | 2907s (48.4 min) |
| wall_clock | 48.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | stone |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | -75,23,-299 |
| hp | 20 |
| food | 20 |
| food_bank | 8 (cooked 8) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
- coal x8
- copper_ingot x9
- raw_iron x10
- leather x1
- diorite x42
- granite x57
- flint x3
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x62
- raw_copper x4
- iron_ingot x8
- lapis_lazuli x30
- andesite x17
- cooked_beef x1
- wooden_sword x1
- diorite x64
- dirt x10
- stone_pickaxe x1
- granite x64
- gravel x4
- cobblestone x64
- cobblestone x64

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:02 |
| stone_pickaxe | 00:02 |
| furnace | 00:02 |
| food_bank_16 | 00:02 |
| raw_iron | 27:02 |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 01:13 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:02 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | FAIL (timeout) |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stripMine | 1046.6 | 36.0% |
| phaseIron | 1036.5 | 35.7% |
| stairwayUp | 488.9 | 16.8% |
| smelt | 190.4 | 6.6% |
| phaseStone | 87.2 | 3.0% |
| burrowSmelt | 24.2 | 0.8% |
| sealNightHole | 22.4 | 0.8% |
| loopPace | 10.4 | 0.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 3 |
| step_budget_aborts | 2 |
| relocations | 0 |
| phase_changes | 1 |

## Last 19 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -48,68,-109 | maxMs=2400s splits=6/18/30m stall=4m deaths<=2 |
| 00:02 | milestone | -48,68,-109 | crafting_table |
| 00:02 | milestone | -48,68,-109 | stone_pickaxe |
| 00:02 | milestone | -48,68,-109 | furnace |
| 00:02 | milestone | -48,68,-109 | food_bank_16 |
| 00:02 | split | -48,68,-109 | SPLIT_2 passed 00:02 |
| 00:02 | checkpoint_skip | -48,68,-109 | existing split2_ready_for_iron kept |
| 01:14 | phase | -48,63,-103 | stone -> iron |
| 01:14 | split | -48,63,-103 | SPLIT_1 passed 01:13 |
| 01:27 | log | -48,61,-102 | MILESTONE STONE_GATHER phase=iron inv={"log":5,"cobblestone":10,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_s |
| 02:08 | lag_spike | -52,68,-109 | tick drift 7106ms |
| 03:16 | lag_spike | -51,69,-288 | keepalive gap 20450ms |
| 03:16 | lag_spike | -51,69,-288 | tick drift 7953ms |
| 19:38 | night_wait_end | -53,16,-287 | first sealed night over — split clocks restarted |
| 27:02 | milestone | -57,15,-310 | raw_iron |
| 46:44 | stall | -74,23,-299 | active=278s maxD=3.0m dy=2.0m no key-item progress |
| 46:44 | stop | -74,23,-299 | STALL_DETECTED |
| 48:25 | log | -75,23,-299 | STEP_CRASH crash: step budget 100s |
| 48:25 | step_fail | -75,23,-299 | crash: step budget 100s |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stripMine` 1047s (36% wall), `phaseIron` 1036s (36% wall), `stairwayUp` 489s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
