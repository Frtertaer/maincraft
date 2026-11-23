# Benchmark Run — run_20261119_093719_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-19T09:37:19.181Z |
| end | 2026-11-19T10:06:32.415Z |
| duration | 1753s (29.2 min) |
| wall_clock | 29.2 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | diamond |
| final_phase | diamond |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 56,58,45 |
| hp | 0.4 |
| food | 0 |
| food_bank | 0 (cooked 0) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split3_iron_ready |

### Inventory (final)
- cobblestone x64
- coal x4
- iron_ingot x6
- flint_and_steel x1
- diorite x63
- stone_axe x1
- andesite x7
- granite x45
- diorite x35
- raw_copper x9
- flint x1
- bucket x2
- crafting_table x1
- furnace x1
- gravel x4
- cobblestone x57
- leather x1
- stone_sword x1
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- cobblestone x64
- shield x1

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 00:46 |
| stone_pickaxe | 00:00 |
| furnace | 00:00 |
| food_bank_16 | — |
| raw_iron | 00:00 |
| shield | 00:00 |
| bucket | 00:00 |
| iron_pickaxe | 00:00 |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:00 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:00 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:00 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| stairwayUp | 420.6 | 24.0% |
| nightSealWait | 326.7 | 18.6% |
| progressionStep | 303.7 | 17.3% |
| pillarShaftUp | 256.8 | 14.6% |
| smelt | 112.8 | 6.4% |
| surfaceForAir | 86.9 | 5.0% |
| loopPace | 84.5 | 4.8% |
| burrowSmelt | 55.6 | 3.2% |
| loopGov | 44.9 | 2.6% |
| phaseDiamond | 36.3 | 2.1% |
| sealNightHole | 12.7 | 0.7% |
| burrowForNight | 10.9 | 0.6% |
| jev | 0.5 | 0.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 5 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 15 (picks: gather_wood=1, scratch_food=14) |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 2 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 25:42 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 25:55 | jev | 56,58,45 | pick=scratch_food status=ok |
| 25:59 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 26:14 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 26:15 | jev | 56,58,45 | pick=scratch_food status=ok |
| 26:32 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 26:36 | jev | 56,58,45 | pick=scratch_food status=ok |
| 26:48 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 26:57 | jev | 56,58,45 | pick=scratch_food status=ok |
| 27:03 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 27:18 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 27:19 | jev | 56,58,45 | pick=scratch_food status=ok |
| 27:33 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 27:42 | jev | 56,58,45 | pick=scratch_food status=ok |
| 27:48 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 28:04 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 28:04 | jev | 56,58,45 | pick=scratch_food status=ok |
| 28:23 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 28:28 | jev | 56,58,45 | pick=scratch_food status=ok |
| 28:42 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 28:49 | jev | 56,58,45 | pick=scratch_food status=ok |
| 28:57 | step_fail | 56,58,45 | scratch shift stuck y=58 |
| 29:09 | jev | 56,58,45 | pick=scratch_food status=ok |
| 29:10 | stall | 56,59,45 | active=240s maxD=1.7m dy=1.0m no key-item progress |
| 29:10 | stop | 56,59,45 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `stairwayUp` 421s (24% wall), `nightSealWait` 327s (19% wall), `progressionStep` 304s (17% wall)
- SWE root cause (engineer notes): _to be filled in after review_
