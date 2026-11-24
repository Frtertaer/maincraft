# Benchmark Run — run_20261124_065824_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T06:58:24.112Z |
| end | 2026-11-24T07:10:32.341Z |
| duration | 728s (12.1 min) |
| wall_clock | 12.1 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -6,77,1 |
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
| phaseNetherBlaze | 693.2 | 95.2% |
| loopPace | 31.7 | 4.4% |
| combat | 3.1 | 0.4% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 1 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:43 | nether_progress | 19,49,10 | tunnel work netD=8.2m |
| 00:57 | nether_progress | 1,49,10 | frontier 19m from portal |
| 01:19 | nether_progress | -18,49,6 | frontier 37m from portal |
| 01:45 | lag_spike | -18,51,0 | tick drift 7665ms |
| 02:01 | nether_progress | -18,53,-2 | tunnel work netD=8.5m |
| 03:34 | nether_progress | -17,59,-9 | tunnel work netD=8.7m |
| 04:42 | nether_progress | -17,65,-17 | tunnel work netD=8.1m |
| 06:27 | nether_progress | -17,72,-17 | tunnel work netD=8.0m |
| 06:39 | nether_progress | -16,74,-19 | frontier 55m from portal |
| 06:39 | hurt | -16,73,-19 | hp=20 food=20 |
| 07:27 | nether_progress | -16,78,-26 | tunnel work netD=8.6m |
| 07:46 | nether_progress | -16,96,-26 | frontier 74m from portal |
| 11:17 | nether_progress | 11,99,-25 | tunnel work netD=22.9m |
| 11:18 | hurt | 11,85,-25 | hp=20 food=18 |
| 12:06 | hurt | 1,81,-26 | hp=15.5 food=17 |
| 12:06 | nether_progress | 1,81,-26 | tunnel work netD=10.4m |
| 12:06 | step_fail | 1,81,-26 | still in lava |
| 12:06 | hurt | 1,81,-26 | hp=9.5 food=17 |
| 12:07 | hurt | 1,81,-26 | hp=5.5 food=17 |
| 12:08 | hurt | 3,81,-26 | hp=1.5 food=17 |
| 12:08 | death | 3,81,-26 | #1 phase=blaze |
| 12:08 | stop | 3,81,-26 | DEATH_LIMIT_REACHED |
| 12:08 | respawn | 3,81,-26 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 693s (95% wall), `loopPace` 32s (4% wall), `combat` 3s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
