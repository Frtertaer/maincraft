# Benchmark Run — run_20261126_062511_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T06:25:11.319Z |
| end | 2026-11-26T06:35:09.639Z |
| duration | 598s (10.0 min) |
| wall_clock | 10.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 9,76,3 |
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
| crafting_table | 00:01 |
| stone_pickaxe | 00:01 |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | 00:01 |
| nether_portal | 00:01 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:01 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 523.8 | 87.5% |
| loopPace | 69.3 | 11.6% |
| dead | 3.6 | 0.6% |
| lavaEscape | 1.5 | 0.3% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 7 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 01:06 | lag_spike | 18,48,10 | tick drift 8371ms |
| 01:07 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 01:18 | lag_spike | 18,49,10 | tick drift 6298ms |
| 01:57 | lag_spike | 18,53,10 | tick drift 6313ms |
| 02:00 | nether_progress | 18,57,10 | tunnel work netD=8.0m |
| 02:09 | nether_progress | 18,59,10 | frontier 18m from portal |
| 03:22 | lag_spike | 18,73,11 | tick drift 5801ms |
| 03:26 | nether_progress | 18,73,17 | tunnel work netD=8.0m |
| 03:33 | nether_progress | 18,73,26 | frontier 36m from portal |
| 03:46 | lag_spike | 18,73,31 | keepalive gap 21434ms |
| 03:46 | lag_spike | 18,73,31 | tick drift 9542ms |
| 03:55 | lag_spike | 18,73,31 | tick drift 6100ms |
| 04:38 | nether_progress | 18,76,-11 | tunnel work netD=37.7m |
| 07:27 | nether_progress | 22,81,-14 | tunnel work netD=8.6m |
| 09:43 | hurt | 23,80,-14 | hp=20 food=20 |
| 09:50 | hurt | 23,77,-17 | hp=20 food=20 |
| 09:51 | hurt | 23,77,-17 | hp=16.3 food=20 |
| 09:51 | hurt | 23,77,-17 | hp=12.5 food=20 |
| 09:52 | hurt | 23,77,-17 | hp=8.6 food=20 |
| 09:56 | hurt | 23,77,-17 | hp=4.7 food=20 |
| 09:56 | hurt | 23,77,-17 | hp=0.8 food=20 |
| 09:56 | death | 23,77,-17 | #1 phase=blaze |
| 09:56 | stop | 23,77,-17 | DEATH_LIMIT_REACHED |
| 09:56 | phase | 23,77,-17 | blaze -> wood |
| 09:56 | respawn | 23,77,-17 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 524s (88% wall), `loopPace` 69s (12% wall), `dead` 4s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
