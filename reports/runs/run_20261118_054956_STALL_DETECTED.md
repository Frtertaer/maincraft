# Benchmark Run — run_20261118_054956_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-18T05:49:56.309Z |
| end | 2026-11-18T05:57:21.517Z |
| duration | 445s (7.4 min) |
| wall_clock | 7.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -9,72,-3 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- dirt x5

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:06 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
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
| phaseWood | 182.5 | 41.0% |
| stairwayUp | 130.3 | 29.3% |
| burrowForNight | 36.2 | 8.1% |
| gotoLogSite | 31.7 | 7.1% |
| phaseDiamond | 25.6 | 5.8% |
| loopPace | 23.5 | 5.3% |
| combat | 10.1 | 2.3% |
| sprintAway | 4.0 | 0.9% |
| dead | 0.9 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 2 |
| jev_calls | 0 |
| server_lag_spikes | 6 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 02:45 | hurt | -6,25,40 | hp=7.3 food=16 |
| 02:46 | hurt | -6,25,40 | hp=6.3 food=16 |
| 02:46 | hurt | -6,25,40 | hp=5.3 food=16 |
| 02:47 | hurt | -6,25,40 | hp=4.3 food=16 |
| 02:47 | hurt | -6,25,40 | hp=3.3 food=16 |
| 02:48 | hurt | -6,25,40 | hp=2.3 food=16 |
| 02:48 | hurt | -6,25,40 | hp=1.3 food=16 |
| 02:49 | hurt | -6,25,40 | hp=0.3 food=16 |
| 02:49 | death | -6,25,40 | #1 phase=diamond |
| 02:49 | phase | -6,25,40 | diamond -> wood |
| 02:49 | respawn | -6,25,40 | phase=wood |
| 02:52 | log | -6,77,2 | drop written off @-6,25,40 |
| 02:54 | hurt | -10,73,0 | hp=20 food=20 |
| 04:02 | step_fail | -9,72,-3 | no log block nearby |
| 04:02 | lag_spike | -9,72,-3 | keepalive gap 20656ms |
| 04:02 | lag_spike | -9,72,-3 | tick drift 5911ms |
| 04:33 | step_fail | -9,72,-3 | no log block nearby |
| 04:33 | lag_spike | -9,72,-3 | tick drift 5923ms |
| 05:04 | lag_spike | -9,72,-3 | tick drift 6220ms |
| 05:33 | step_fail | -9,72,-3 | trek to forest biome (-0.7,0.7) |
| 06:05 | lag_spike | -9,72,-3 | tick drift 6976ms |
| 07:00 | lag_spike | -9,72,-3 | tick drift 5628ms |
| 07:23 | stall | -9,72,-2 | active=268s maxD=2.2m dy=1.6m no key-item progress |
| 07:23 | stop | -9,72,-2 | STALL_DETECTED |
| 07:23 | step_fail | -9,72,-3 | trek to forest biome (-0.7,0.7) |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseWood` 183s (41% wall), `stairwayUp` 130s (29% wall), `burrowForNight` 36s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
