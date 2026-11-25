# Benchmark Run — run_20261125_000727_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T00:07:27.225Z |
| end | 2026-11-25T00:13:25.027Z |
| duration | 358s (6.0 min) |
| wall_clock | 6.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 7,68,-1 |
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
| phaseNetherBlaze | 315.8 | 88.2% |
| loopPace | 27.3 | 7.6% |
| combat | 14.0 | 3.9% |
| dead | 0.5 | 0.1% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:47 | nether_progress | 11,45,10 | tunnel work netD=8.3m |
| 00:56 | nether_progress | -1,45,10 | frontier 18m from portal |
| 01:15 | nether_progress | -19,45,10 | frontier 37m from portal |
| 02:06 | nether_progress | -20,48,-6 | tunnel work netD=16.1m |
| 02:40 | nether_progress | -20,54,-11 | tunnel work netD=8.1m |
| 03:57 | nether_progress | -20,64,-24 | frontier 55m from portal |
| 04:35 | nether_progress | -17,71,-26 | tunnel work netD=8.1m |
| 05:25 | nether_progress | -17,74,-16 | tunnel work netD=10.4m |
| 05:38 | hurt | -16,78,-15 | hp=20 food=20 |
| 05:43 | hurt | -18,77,-16 | hp=16.5 food=20 |
| 05:48 | hurt | -18,76,-16 | hp=11.5 food=19 |
| 05:53 | hurt | -18,76,-17 | hp=10.5 food=20 |
| 05:57 | hurt | -18,76,-17 | hp=2.6 food=20 |
| 05:57 | death | -18,76,-17 | #1 phase=blaze |
| 05:57 | stop | -18,76,-17 | DEATH_LIMIT_REACHED |
| 05:57 | phase | -18,76,-17 | blaze -> wood |
| 05:57 | respawn | -18,76,-17 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 316s (88% wall), `loopPace` 27s (8% wall), `combat` 14s (4% wall)
- SWE root cause (engineer notes): _to be filled in after review_
