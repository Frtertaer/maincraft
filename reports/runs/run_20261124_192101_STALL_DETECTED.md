# Benchmark Run — run_20261124_192101_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-24T19:21:01.712Z |
| end | 2026-11-24T19:48:59.994Z |
| duration | 1678s (28.0 min) |
| wall_clock | 28.0 min |
| clock_mode | wall |
| stage | fresh |
| stop_reason | **STALL_DETECTED** |
| start_phase | blaze |
| final_phase | blaze |
| clear | false |
| deaths | 0 (limit 1) |
| final_pos | 177,109,-160 |
| hp | 20 |
| food | 20 |
| food_bank | 120 (cooked 120) |
| llmOk | false |
| checkpoint | saved -> checkpoints/split4_diamond_pick |

### Inventory (final)
- stick x1
- diamond x1
- gravel x8
- bucket x1
- stone_axe x1
- bucket x1
- gold_nugget x20
- iron_pickaxe x1
- wheat_seeds x1
- netherrack x64
- iron_ingot x1
- cooked_porkchop x15
- basalt x64
- leather x1
- basalt x64
- birch_log x6
- coal x5
- flint_and_steel x1
- flint x1
- oak_log x2
- stone_sword x1
- diamond_pickaxe x1
- iron_sword x1
- golden_boots x1
- shield x1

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
| phaseNetherBlaze | 1308.4 | 78.0% |
| loopPace | 369.5 | 22.0% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 17 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 0 |

## Last 25 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 09:15 | nether_progress | 140,116,38 | frontier 146m from portal |
| 09:41 | lag_spike | 155,116,38 | tick drift 6034ms |
| 09:48 | nether_progress | 161,116,38 | frontier 165m from portal |
| 10:27 | nether_progress | 182,116,38 | frontier 183m from portal |
| 10:49 | lag_spike | 190,116,38 | tick drift 5609ms |
| 11:09 | nether_progress | 202,116,38 | frontier 201m from portal |
| 11:38 | nether_progress | 222,116,38 | frontier 220m from portal |
| 11:46 | lag_spike | 224,116,38 | tick drift 5977ms |
| 13:12 | lag_spike | 232,116,6 | tick drift 6032ms |
| 14:25 | lag_spike | 230,116,13 | tick drift 5956ms |
| 15:19 | lag_spike | 218,116,1 | tick drift 6467ms |
| 17:31 | lag_spike | 198,116,-68 | tick drift 6164ms |
| 18:58 | nether_progress | 198,116,-126 | frontier 238m from portal |
| 19:04 | lag_spike | 198,116,-126 | keepalive gap 20638ms |
| 19:04 | lag_spike | 198,116,-126 | tick drift 6386ms |
| 19:35 | lag_spike | 198,116,-139 | tick drift 6545ms |
| 20:20 | nether_progress | 175,114,-138 | tunnel work netD=26.0m |
| 20:34 | lag_spike | 176,115,-139 | keepalive gap 20548ms |
| 20:34 | lag_spike | 176,115,-139 | tick drift 5748ms |
| 21:00 | lag_spike | 176,115,-146 | tick drift 5568ms |
| 21:17 | lag_spike | 176,115,-153 | tick drift 5686ms |
| 21:40 | lag_spike | 176,115,-159 | tick drift 7813ms |
| 21:55 | nether_progress | 177,112,-159 | tunnel work netD=13.1m |
| 27:57 | stall | 177,109,-160 | active=362s maxD=3.3m dy=2.2m win=6m no key-item progress |
| 27:57 | stop | 177,109,-160 | STALL_DETECTED |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (6m of active time without key-item progress and <20m movement)
- Biggest time sinks: `phaseNetherBlaze` 1308s (78% wall), `loopPace` 370s (22% wall)
- SWE root cause (engineer notes): _to be filled in after review_
