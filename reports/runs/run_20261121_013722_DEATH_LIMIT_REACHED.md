# Benchmark Run — run_20261121_013722_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-21T01:37:22.249Z |
| end | 2026-11-21T01:41:49.749Z |
| duration | 268s (4.5 min) |
| wall_clock | 4.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | portal |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -6,73,1 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
_empty_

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
| gotoLogSite | 56.5 | 21.1% |
| sealNightHole | 51.9 | 19.4% |
| loopPace | 51.1 | 19.1% |
| nightSealWait | 30.0 | 11.2% |
| combat | 26.4 | 9.9% |
| phaseNetherBlaze | 18.0 | 6.7% |
| lag_parked | 15.8 | 5.9% |
| phasePortal | 15.5 | 5.8% |
| stairwayUp | 1.6 | 0.6% |
| dead | 0.5 | 0.2% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 1 |
| jev_calls | 0 |
| server_lag_spikes | 4 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:34 | log | -9,76,9 | drop written off @10,41,21 |
| 01:51 | night_wait_end | -9,69,9 | first sealed night over — split clocks restarted |
| 03:05 | step_fail | -29,71,9 | no log block nearby |
| 03:05 | lag_spike | -29,71,9 | keepalive gap 23220ms |
| 03:05 | disconnect | -29,71,9 | socket lost — stall watchdog parked |
| 03:05 | log | -29,71,9 | kicked: [object Object] |
| 03:05 | log | -29,71,9 | connection ended: socketClosed |
| 03:05 | lag_spike | -29,71,9 | tick drift 9709ms |
| 03:06 | reconnect | -29,71,9 | connection lost — attempt 1/10 |
| 03:11 | reconnected | -29,70,9 | socket back after 7s parked |
| 03:47 | step_fail | -24,66,20 | trek to village for wood |
| 03:56 | lag_spike | -24,67,20 | tick drift 8651ms |
| 04:13 | hurt | -38,63,20 | hp=20 food=20 |
| 04:19 | hurt | -29,55,11 | hp=19.3 food=20 |
| 04:20 | hurt | -29,54,11 | hp=16.3 food=20 |
| 04:21 | hurt | -29,53,10 | hp=14.3 food=19 |
| 04:22 | hurt | -29,53,9 | hp=11.3 food=19 |
| 04:23 | hurt | -28,51,9 | hp=8.3 food=19 |
| 04:24 | hurt | -28,50,8 | hp=6.3 food=19 |
| 04:25 | hurt | -29,50,7 | hp=3.3 food=17 |
| 04:26 | hurt | -29,49,6 | hp=0.3 food=17 |
| 04:26 | death | -29,49,6 | #2 phase=wood |
| 04:26 | stop | -29,49,6 | DEATH_LIMIT_REACHED |
| 04:26 | log | -29,49,6 | [camp] zone 10,19 |
| 04:26 | respawn | -29,49,6 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `gotoLogSite` 56s (21% wall), `sealNightHole` 52s (19% wall), `loopPace` 51s (19% wall)
- SWE root cause (engineer notes): _to be filled in after review_
