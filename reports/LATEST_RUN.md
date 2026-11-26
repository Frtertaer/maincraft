# Benchmark Run — run_20261126_083452_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-26T08:34:52.874Z |
| end | 2026-11-26T08:44:02.742Z |
| duration | 550s (9.2 min) |
| wall_clock | 9.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | -1,70,6 |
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
| phaseNetherBlaze | 377.4 | 68.6% |
| loopPace | 165.4 | 30.1% |
| combat | 6.3 | 1.2% |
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
| column_relocations | 0 |
| phase_changes | 1 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | milestone | 18,41,10 | bucket |
| 00:00 | milestone | 18,41,10 | iron_pickaxe |
| 00:00 | milestone | 18,41,10 | nether_portal |
| 00:00 | split | 18,41,10 | SPLIT_1 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_2 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_3 auto-passed (nether resume) |
| 00:00 | split | 18,41,10 | SPLIT_4 passed 00:00 |
| 00:00 | checkpoint_skip | 18,41,10 | existing split3_iron_ready kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_nether_entered kept |
| 00:00 | checkpoint_skip | 18,41,10 | existing split4_diamond_pick kept |
| 00:59 | nether_progress | 19,49,9 | tunnel work netD=8.3m |
| 01:31 | nether_progress | 19,59,9 | frontier 18m from portal |
| 02:40 | lag_spike | 19,71,29 | tick drift 5992ms |
| 03:12 | nether_progress | 19,75,9 | tunnel work netD=8.1m |
| 07:59 | nether_progress | 19,71,17 | tunnel work netD=9.2m |
| 08:20 | nether_progress | 19,71,30 | frontier 36m from portal |
| 08:30 | lag_spike | 19,71,33 | tick drift 8169ms |
| 09:03 | hurt | 19,71,18 | hp=20 food=20 |
| 09:09 | hurt | 18,66,20 | hp=16.8 food=20 |
| 09:09 | nether_progress | 16,55,21 | tunnel work netD=18.5m |
| 09:09 | hurt | 16,50,21 | hp=11.6 food=20 |
| 09:09 | death | 15,49,22 | #1 phase=blaze |
| 09:09 | stop | 15,49,22 | DEATH_LIMIT_REACHED |
| 09:09 | respawn | 15,49,22 | phase=wood |
| 09:09 | phase | -1,70,6 | blaze -> wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 377s (69% wall), `loopPace` 165s (30% wall), `combat` 6s (1% wall)
- SWE root cause (engineer notes): _to be filled in after review_
