# Benchmark Run — run_20261120_222828_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T22:28:28.534Z |
| end | 2026-11-20T22:41:57.773Z |
| duration | 809s (13.5 min) |
| wall_clock | 13.5 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | portal |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 2) |
| final_pos | -20,68,-36 |
| hp | 5.3 |
| food | 12 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- dirt x7
- sand x24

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
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 35:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| nightSealWait | 516.0 | 63.8% |
| burrowForNight | 119.5 | 14.8% |
| gotoLogSite | 50.5 | 6.2% |
| phaseWood | 42.7 | 5.3% |
| sealNightHole | 37.6 | 4.6% |
| loopPace | 32.0 | 4.0% |
| phasePortal | 5.5 | 0.7% |
| sprintAway | 4.0 | 0.5% |
| lavaEscape | 1.0 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 14 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:12 | log | 9,76,-1 | drop written off @61,-55,57 |
| 00:19 | hurt | 9,70,-1 | hp=20 food=20 |
| 00:40 | hurt | 11,67,-1 | hp=20 food=20 |
| 00:40 | hurt | 11,67,-1 | hp=19.3 food=20 |
| 00:41 | hurt | 11,67,-1 | hp=18.7 food=20 |
| 00:41 | hurt | 12,67,-1 | hp=17.8 food=20 |
| 00:42 | hurt | 12,67,-1 | hp=17 food=20 |
| 00:42 | hurt | 13,67,-1 | hp=16.2 food=20 |
| 00:43 | hurt | 13,67,-1 | hp=15.3 food=20 |
| 00:43 | hurt | 13,67,-1 | hp=14.3 food=20 |
| 00:44 | hurt | 13,67,-1 | hp=13.3 food=20 |
| 00:44 | hurt | 13,67,-1 | hp=12.3 food=20 |
| 00:45 | hurt | 13,67,-1 | hp=11.3 food=20 |
| 00:45 | hurt | 13,67,-1 | hp=10.3 food=20 |
| 00:46 | hurt | 13,67,-1 | hp=9.3 food=20 |
| 00:46 | hurt | 13,67,-1 | hp=8.3 food=20 |
| 00:47 | hurt | 13,67,-1 | hp=8.3 food=20 |
| 00:47 | hurt | 13,67,-1 | hp=7.3 food=19 |
| 00:48 | hurt | 13,67,0 | hp=6.3 food=19 |
| 00:48 | hurt | 13,67,0 | hp=5.3 food=19 |
| 02:36 | lag_spike | 13,68,-3 | tick drift 5804ms |
| 13:14 | night_wait_end | -19,66,-33 | first sealed night over — split clocks restarted |
| 13:16 | stall | -19,66,-33 | active=250s maxD=0.0m dy=0.0m no key-item progress |
| 13:16 | stop | -19,66,-33 | STALL_DETECTED |
| 13:19 | log | -19,66,-33 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `nightSealWait` 516s (64% wall), `burrowForNight` 120s (15% wall), `gotoLogSite` 51s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
