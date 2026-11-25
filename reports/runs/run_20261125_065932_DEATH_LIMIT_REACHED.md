# Benchmark Run — run_20261125_065932_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T06:59:32.806Z |
| end | 2026-11-25T07:05:11.468Z |
| duration | 339s (5.6 min) |
| wall_clock | 5.6 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -9,72,4 |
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
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 232.3 | 68.6% |
| combat | 84.5 | 25.0% |
| loopPace | 21.6 | 6.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:45 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 01:23 | nether_progress | 18,57,10 | tunnel work netD=8.0m |
| 02:01 | nether_progress | 18,59,11 | frontier 18m from portal |
| 02:53 | nether_progress | 18,73,27 | frontier 37m from portal |
| 03:02 | lag_spike | 18,73,31 | keepalive gap 20332ms |
| 03:02 | lag_spike | 18,73,31 | tick drift 5987ms |
| 04:05 | hurt | 18,73,-10 | hp=20 food=20 |
| 04:30 | nether_progress | 18,71,-10 | tunnel work netD=38.0m |
| 05:10 | hurt | 16,67,-9 | hp=20 food=20 |
| 05:11 | hurt | 16,60,-9 | hp=16.1 food=20 |
| 05:13 | nether_progress | 16,60,-9 | tunnel work netD=11.2m |
| 05:14 | hurt | 16,60,-9 | hp=12.2 food=20 |
| 05:14 | hurt | 16,60,-9 | hp=11.2 food=20 |
| 05:28 | hurt | 17,62,-9 | hp=20 food=20 |
| 05:31 | hurt | 17,65,-7 | hp=17.7 food=20 |
| 05:32 | hurt | 17,64,-7 | hp=11.7 food=20 |
| 05:35 | hurt | 18,62,-8 | hp=9.7 food=19 |
| 05:36 | hurt | 17,62,-8 | hp=7.7 food=20 |
| 05:37 | hurt | 17,61,-9 | hp=3.7 food=20 |
| 05:37 | hurt | 17,61,-9 | hp=1.7 food=20 |
| 05:37 | death | 17,61,-9 | #1 phase=blaze |
| 05:37 | stop | 17,61,-9 | DEATH_LIMIT_REACHED |
| 05:37 | respawn | 17,61,-9 | phase=wood |
| 05:37 | phase | -9,72,4 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 232s (69% wall), `combat` 85s (25% wall), `loopPace` 22s (6% wall)
- SWE root cause (engineer notes): _to be filled in after review_
