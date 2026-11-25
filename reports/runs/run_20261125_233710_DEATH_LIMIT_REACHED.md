# Benchmark Run — run_20261125_233710_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-25T23:37:10.309Z |
| end | 2026-11-25T23:42:32.201Z |
| duration | 322s (5.4 min) |
| wall_clock | 5.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 9,71,-4 |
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
| phaseNetherBlaze | 277.6 | 86.2% |
| loopPace | 42.3 | 13.1% |
| lavaEscape | 1.5 | 0.5% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 2 |
| step_budget_aborts | 0 |
| relocations | 0 |
| column_relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 01:37 | nether_progress | 18,49,10 | tunnel work netD=8.0m |
| 02:06 | lag_spike | 18,50,10 | tick drift 6177ms |
| 02:26 | nether_progress | 18,57,11 | tunnel work netD=8.1m |
| 02:27 | nether_progress | 18,59,11 | frontier 18m from portal |
| 03:21 | lag_spike | -2,67,11 | tick drift 5856ms |
| 03:24 | nether_progress | -8,67,11 | frontier 36m from portal |
| 05:19 | hurt | -13,64,-1 | hp=20 food=20 |
| 05:19 | hurt | -13,64,-1 | hp=16.9 food=20 |
| 05:20 | hurt | -13,64,-1 | hp=13.5 food=20 |
| 05:20 | hurt | -13,64,-1 | hp=10 food=20 |
| 05:21 | hurt | -14,64,-1 | hp=6.4 food=20 |
| 05:21 | hurt | -14,64,-1 | hp=2.7 food=20 |
| 05:21 | death | -14,64,-1 | #1 phase=blaze |
| 05:21 | stop | -14,64,-1 | DEATH_LIMIT_REACHED |
| 05:21 | respawn | -14,64,-1 | phase=wood |
| 05:21 | step_fail | 9,71,-4 | still in lava |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 278s (86% wall), `loopPace` 42s (13% wall), `lavaEscape` 2s (0% wall)
- SWE root cause (engineer notes): _to be filled in after review_
