# Benchmark Run — run_20261124_230910_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T23:09:10.732Z |
| end | 2026-11-24T23:22:13.576Z |
| duration | 783s (13.0 min) |
| wall_clock | 13.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 9,75,6 |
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
| phaseNetherBlaze | 767.7 | 98.1% |
| loopPace | 14.3 | 1.8% |
| dead | 0.5 | 0.1% |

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
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:38 | nether_progress | 18,49,10 | tunnel work netD=8.2m |
| 00:43 | nether_progress | 18,59,10 | frontier 18m from portal |
| 00:52 | nether_progress | 18,77,10 | frontier 36m from portal |
| 01:03 | nether_progress | 18,95,10 | frontier 54m from portal |
| 01:45 | nether_progress | 18,114,10 | frontier 73m from portal |
| 04:28 | nether_progress | 72,114,6 | frontier 91m from portal |
| 05:45 | nether_progress | 97,116,7 | frontier 109m from portal |
| 07:01 | nether_progress | 121,116,7 | frontier 128m from portal |
| 08:03 | lag_spike | 140,116,7 | tick drift 5620ms |
| 09:03 | lag_spike | 139,116,22 | tick drift 5795ms |
| 09:33 | nether_progress | 142,116,28 | frontier 147m from portal |
| 10:12 | nether_progress | 163,116,28 | frontier 165m from portal |
| 11:14 | nether_progress | 184,116,28 | frontier 184m from portal |
| 11:47 | nether_progress | 204,116,28 | frontier 202m from portal |
| 12:27 | nether_progress | 223,116,28 | frontier 220m from portal |
| 12:47 | nether_progress | 243,116,28 | frontier 238m from portal |
| 13:02 | hurt | 254,84,28 | hp=20 food=20 |
| 13:02 | death | 254,84,28 | #1 phase=blaze |
| 13:02 | stop | 254,84,28 | DEATH_LIMIT_REACHED |
| 13:02 | phase | 254,84,28 | blaze -> wood |
| 13:02 | respawn | 254,84,28 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 768s (98% wall), `loopPace` 14s (2% wall), `dead` 1s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
