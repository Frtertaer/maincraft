# Benchmark Run — run_20261120_004215_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-20T00:42:15.126Z |
| end | 2026-11-20T01:23:40.800Z |
| duration | 2486s (41.4 min) |
| wall_clock | 41.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | diamond |
| final_phase | wood |
| clear | false |
| deaths | 2 (limit 2) |
| final_pos | -9,77,-2 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split2_ready_for_iron |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:04 |
| stone_pickaxe | 00:04 |
| furnace | 21:09 |
| food_bank_16 | 00:04 |
| raw_iron | — |
| shield | 00:04 |
| bucket | 00:04 |
| iron_pickaxe | 00:04 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:04 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:04 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:04 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseDiamond | 750.1 | 30.2% |
| phaseIron | 581.8 | 23.4% |
| phaseStone | 543.4 | 21.9% |
| phaseWood | 167.2 | 6.7% |
| loopGov | 125.7 | 5.1% |
| burrowForNight | 78.2 | 3.1% |
| lag_parked | 62.4 | 2.5% |
| loopPace | 60.7 | 2.4% |
| stairwayUp | 24.1 | 1.0% |
| smelt | 22.2 | 0.9% |
| surfaceForAir | 21.8 | 0.9% |
| stockFood | 13.7 | 0.6% |
| foodExpeditionLeg | 11.7 | 0.5% |
| sealNightHole | 9.6 | 0.4% |
| phasePortal | 6.6 | 0.3% |
| sprintAway | 4.0 | 0.2% |
| swimToLand | 1.6 | 0.1% |
| dead | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 1 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 5 |
| step_budget_aborts | 0 |
| relocations | 5 |
| phase_changes | 5 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 41:14 | hurt | 137,-48,115 | hp=16 food=20 |
| 41:14 | hurt | 137,-48,115 | hp=16 food=20 |
| 41:15 | hurt | 137,-48,115 | hp=15.6 food=20 |
| 41:15 | hurt | 137,-48,115 | hp=15.2 food=20 |
| 41:16 | hurt | 137,-48,115 | hp=14.7 food=20 |
| 41:16 | hurt | 137,-48,115 | hp=14 food=20 |
| 41:17 | hurt | 137,-48,115 | hp=13.1 food=20 |
| 41:17 | hurt | 137,-48,115 | hp=12.3 food=20 |
| 41:18 | hurt | 137,-48,115 | hp=11.4 food=20 |
| 41:18 | hurt | 137,-48,115 | hp=10.5 food=20 |
| 41:19 | hurt | 137,-48,115 | hp=9.7 food=20 |
| 41:19 | hurt | 137,-48,115 | hp=8.7 food=20 |
| 41:20 | hurt | 137,-48,115 | hp=7.7 food=20 |
| 41:20 | hurt | 137,-48,115 | hp=6.7 food=20 |
| 41:21 | hurt | 137,-48,115 | hp=5.7 food=20 |
| 41:21 | hurt | 137,-48,115 | hp=4.7 food=20 |
| 41:22 | hurt | 137,-48,115 | hp=3.7 food=20 |
| 41:22 | hurt | 137,-48,115 | hp=2.7 food=20 |
| 41:23 | hurt | 137,-48,115 | hp=2.7 food=19 |
| 41:23 | hurt | 137,-48,115 | hp=1.7 food=19 |
| 41:24 | hurt | 137,-48,115 | hp=0.7 food=19 |
| 41:24 | death | 137,-48,115 | #2 phase=portal |
| 41:24 | stop | 137,-48,115 | DEATH_LIMIT_REACHED |
| 41:24 | respawn | 137,-48,115 | phase=portal |
| 41:24 | phase | -9,77,-2 | portal -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (2 deaths >= limit 2)
- Biggest time sinks: `phaseDiamond` 750s (30% wall), `phaseIron` 582s (23% wall), `phaseStone` 543s (22% wall)
- SWE root cause (engineer notes): _to be filled in after review_
