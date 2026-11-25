# Benchmark Run — run_20261125_064558_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T06:45:58.106Z |
| end | 2026-11-25T06:54:55.171Z |
| duration | 537s (9.0 min) |
| wall_clock | 9.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -1,76,11 |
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
| phaseNetherBlaze | 434.1 | 80.8% |
| loopPace | 99.5 | 18.5% |
| dead | 2.1 | 0.4% |
| lavaEscape | 1.0 | 0.2% |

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
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:40 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 01:45 | nether_progress | 18,57,12 | tunnel work netD=8.5m |
| 01:46 | nether_progress | 18,59,12 | frontier 18m from portal |
| 03:02 | nether_progress | 10,70,12 | tunnel work netD=8.3m |
| 03:17 | nether_progress | -4,70,12 | frontier 36m from portal |
| 04:10 | nether_progress | -13,68,0 | tunnel work netD=14.7m |
| 07:16 | nether_progress | -15,69,-8 | tunnel work netD=13.9m |
| 08:52 | hurt | -13,71,-8 | hp=20 food=20 |
| 08:53 | hurt | -13,71,-8 | hp=16.9 food=20 |
| 08:53 | hurt | -13,71,-8 | hp=13.5 food=20 |
| 08:55 | hurt | -13,71,-7 | hp=10 food=20 |
| 08:55 | hurt | -13,71,-7 | hp=6.2 food=20 |
| 08:55 | hurt | -13,71,-7 | hp=2.5 food=20 |
| 08:55 | death | -13,71,-7 | #1 phase=blaze |
| 08:55 | stop | -13,71,-7 | DEATH_LIMIT_REACHED |
| 08:55 | phase | -13,71,-7 | blaze -> wood |
| 08:55 | respawn | -13,71,-7 | phase=wood |
| 08:56 | step_fail | -1,76,11 | still in lava |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 434s (81% wall), `loopPace` 99s (19% wall), `dead` 2s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
