# Benchmark Run — run_20261124_201220_DEATH_LIMIT_REACHED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T20:12:20.472Z |
| end | 2026-11-24T20:17:42.363Z |
| duration | 322s (5.4 min) |
| wall_clock | 5.4 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **DEATH_LIMIT_REACHED** |
| start_phase | blaze |
| final_phase | wood |
| clear | false |
| deaths | 1 (limit 1) |
| final_pos | 3,65,5 |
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
| crafting_table | — |
| stone_pickaxe | — |
| furnace | — |
| food_bank_16 | 00:01 |
| raw_iron | — |
| shield | 00:01 |
| bucket | 00:01 |
| iron_pickaxe | — |
| nether_portal | 00:01 |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 00:01 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | 00:01 | PASS |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | 00:01 | PASS |
| SPLIT_4 nether entry | in the_nether or lit portal within 12m | 45:00 | 00:01 | PASS |
| SPLIT_5 blaze rods | blaze_rod >= 7 within 35m of nether entry | 60:00 | — | pending at cutoff |
| SPLIT_6 stronghold ready | blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry | 55:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| phaseNetherBlaze | 254.2 | 79.0% |
| loopPace | 67.5 | 21.0% |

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

## Last 23 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | 177,109,-160 | maxMs=3600s splits=6/18/30/45/60/55m stall=4m deaths<=1 |
| 00:01 | milestone | 177,109,-160 | food_bank_16 |
| 00:01 | milestone | 177,109,-160 | shield |
| 00:01 | milestone | 177,109,-160 | bucket |
| 00:01 | milestone | 177,109,-160 | nether_portal |
| 00:01 | split | 177,109,-160 | SPLIT_1 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_2 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_3 auto-passed (nether resume) |
| 00:01 | split | 177,109,-160 | SPLIT_4 passed 00:01 |
| 00:01 | checkpoint_skip | 177,109,-160 | existing split4_nether_entered kept |
| 01:18 | checkpoint_skip | 177,109,-160 | existing split3_iron_ready kept |
| 01:18 | checkpoint_skip | 177,109,-160 | existing split4_diamond_pick kept |
| 02:45 | nether_progress | 176,105,-168 | tunnel work netD=8.7m |
| 03:26 | nether_progress | 192,103,-168 | frontier 18m from portal |
| 03:45 | nether_progress | 211,102,-169 | frontier 36m from portal |
| 03:57 | log | 219,102,-170 | MILESTONE NETHER_EXPLORE phase=blaze inv={"log":8,"cobblestone":0,"iron_ingot":1,"diamond":2,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and |
| 04:17 | nether_progress | 230,99,-169 | frontier 55m from portal |
| 05:05 | nether_progress | 229,100,-139 | tunnel work netD=30.5m |
| 05:21 | nether_progress | 214,62,-116 | frontier 74m from portal |
| 05:21 | hurt | 214,62,-116 | hp=20 food=20 |
| 05:21 | death | 214,62,-116 | #1 phase=blaze |
| 05:21 | stop | 214,62,-116 | DEATH_LIMIT_REACHED |
| 05:21 | respawn | 214,62,-116 | phase=wood |

## SWE Root Cause Analysis
- Stop reason: **DEATH_LIMIT_REACHED** (1 deaths >= limit 1)
- Biggest time sinks: `phaseNetherBlaze` 254s (79% wall), `loopPace` 68s (21% wall)
- SWE root cause (engineer notes): _to be filled in after review_
