# Benchmark Run — run_20261105_183854_STALL_DETECTED

## Summary
| field | value |
|---|---|
| start | 2026-11-05T16:38:54.320Z |
| end | 2026-11-05T16:48:54.483Z |
| duration | 600s (10.0 min active) |
| wall_clock | 10.0 min |
| clock_mode | active — 0.0 min host-park excluded |
| stage | split2 |
| stop_reason | **STALL_DETECTED** |
| start_phase | wood |
| final_phase | iron |
| clear | false |
| deaths | 0 (limit 2) |
| final_pos | 225,67,-361 |
| hp | 20 |
| food | 20 |
| food_bank | 1 (cooked 1) |
| llmOk | false |
| checkpoint | not reached |

### Inventory (final)
- stone_axe x1
- oak_log x6
- cooked_porkchop x1
- dirt x2
- stick x6
- stone_pickaxe x1
- stone_sword x1
- crafting_table x1
- cobblestone x3

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
| crafting_table | 02:30 |
| stone_pickaxe | 02:30 |
| furnace | 02:30 |
| food_bank_16 | — |
| raw_iron | — |
| shield | — |
| bucket | — |
| iron_pickaxe | — |
| nether_portal | — |

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
| SPLIT_1 stone tools | stone_pickaxe + stone_axe|sword + furnace + 8 cobble | 06:00 | 02:30 | PASS |
| SPLIT_2 mine ready | hp>=16 + food>=16 + furnace | 18:00 | — | pending at cutoff |
| SPLIT_3 iron kit | shield + iron_pickaxe + bucket | 30:00 | — | pending at cutoff |

## Time Breakdown
| action | sec | % of run |
|---|---|---|
| loopPace | 221.1 | 36.8% |
| phaseWood | 191.7 | 31.9% |
| foodExpeditionLeg | 67.1 | 11.2% |
| stockFood | 51.0 | 8.5% |
| smelt | 34.0 | 5.7% |
| burrowSmelt | 24.0 | 4.0% |
| eat | 6.5 | 1.1% |
| sealNightHole | 4.5 | 0.7% |

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | 0 |
| combat_zero_hit_aborts | 0 |
| jev_calls | 0 |
| server_lag_spikes | 0 |
| step_budget_aborts | 0 |
| relocations | 0 |
| phase_changes | 2 |

## Last 14 Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
| 00:00 | run_start | -39,71,-276 | maxMs=600s splits=6/18/30m stall=4m deaths<=2 |
| 00:00 | stage | -39,71,-276 | RUN_STAGE=split2 — kit given via /give, earned splits pre-marked |
| 00:04 | step_fail | -40,77,-269 | no log block nearby |
| 00:19 | hurt | -36,76,-267 | hp=20 food=20 |
| 02:05 | step_fail | -36,74,-266 | no log block nearby |
| 02:41 | step_fail | 6,75,-362 | trek to forest biome (0.4,-0.9) |
| 03:00 | phase | 5,70,-355 | wood -> stone |
| 03:02 | phase | 5,70,-355 | stone -> iron |
| 03:20 | log | 3,69,-364 | MILESTONE WOOD_GATHER phase=iron inv={"log":9,"cobblestone":7,"iron_ingot":0,"diamond":0,"obsidian":0,"blaze_rod":0,"ender_pearl":0,"ender_eye":0,"flint_and_ste |
| 03:38 | hurt | 55,64,-355 | hp=20 food=13 |
| 09:36 | night_wait_end | 225,67,-361 | first sealed night over — split1 clock restarted |
| 09:59 | stall | 225,67,-361 | active=240s maxD=9.4m no key-item progress |
| 09:59 | stop | 225,67,-361 | STALL_DETECTED |
| 10:00 | log | 225,67,-361 | [burrow] night seal failed — not pillaring |

## SWE Root Cause Analysis
- Stop reason: **STALL_DETECTED** (4m of active time without key-item progress and <20m movement)
- Biggest time sinks: `loopPace` 221s (37% wall), `phaseWood` 192s (32% wall), `foodExpeditionLeg` 67s (11% wall)
- SWE root cause (engineer notes): CLEAN RUN — zero park (wall=active=10min, foreground monitoring held the container). SPLIT_1 PASS 02:30 (stage kit), phase ratchet held iron all run (no regression — fix confirmed). STOP cause: real progression bug — food trek wedged 5m from target at 225,-361 for 220+ steps because stairwayUp's ok=true on rose=0.0 reset _trekStall every step so the 90-120deg turn never armed. NEW names-sig stall watchdog caught it exactly (active=240s maxD=9.4m) — previously count-sig reset on every dupe craft. Fix loaded for next run: only rose>0.8 clears _trekStall -> turn arms after 2 dead stairs, leg abandons after 4 turns.
