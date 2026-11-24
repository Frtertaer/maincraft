# Benchmark Run — run_20261124_191612_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T19:16:12.311Z |
| end | 2026-11-24T19:16:37.643Z |
| duration | 25s (0.4 min) |
| wall_clock | 0.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 10,76,0 |
| hp | 20 |
| food | 20 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_nether_entered |

### Inventory (final)
_empty_

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:03 |
| stone_pickaxe | — |
| furnace | — |
| food_bank_16 | 00:03 |
| raw_iron | — |
| shield | 00:03 |
| bucket | 00:03 |
| iron_pickaxe | 00:03 |
| nether_portal | 00:03 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:03 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:03 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:03 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:03 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 40:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 23.0 | 90.9% |
| loopPace | 1.9 | 7.6% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 21 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 246,108,229 | maxMs=2400s splits=6/18/30/45/40/55m stall=4m deaths<=1 |
| 00:03 | milestone | 246,108,229 | crafting_table |
| 00:03 | milestone | 246,108,229 | food_bank_16 |
| 00:03 | milestone | 246,108,229 | shield |
| 00:03 | milestone | 246,108,229 | bucket |
| 00:03 | milestone | 246,108,229 | iron_pickaxe |
| 00:03 | milestone | 246,108,229 | nether_portal |
| 00:03 | split | 246,108,229 | SPLIT_1 auto-passed (nether resume) |
| 00:03 | split | 246,108,229 | SPLIT_2 auto-passed (nether resume) |
| 00:03 | split | 246,108,229 | SPLIT_3 auto-passed (nether resume) |
| 00:03 | split | 246,108,229 | SPLIT_4 passed 00:03 |
| 00:03 | checkpoint_skip | 246,108,229 | existing split3_iron_ready kept |
| 00:03 | checkpoint_skip | 246,108,229 | existing split4_nether_entered kept |
| 00:23 | nether_progress | 246,65,229 | frontier 43m from portal |
| 00:24 | nether_progress | 246,28,229 | frontier 80m from portal |
| 00:24 | hurt | 246,25,229 | hp=20 food=20 |
| 00:24 | step_fail | 246,25,229 | still in lava |
| 00:25 | hurt | 245,27,229 | hp=2 food=20 |
| 00:25 | death | 245,27,229 | #1 phase=blaze |
| 00:25 | stop | 245,27,229 | DEATH_LIMIT_REACHED |
| 00:25 | respawn | 245,27,229 | phase=diamond |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 23s (91% wall), `loopPace` 2s (8% wall)
- SWE root cause (engineer notes): _to be filled in after review_
