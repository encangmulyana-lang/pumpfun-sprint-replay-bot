[![make.fun](https://make.fun/badge/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac.svg)](https://make.fun/bounty/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac)
[![rank](https://make.fun/badge/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac/encangmulyana-lang/pumpfun-sprint-replay-bot/rank.svg)](https://make.fun/bounty/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac/leaderboard)
[![reward](https://make.fun/badge/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac/encangmulyana-lang/pumpfun-sprint-replay-bot/reward.svg)](https://make.fun/bounty/u-rapid-coyote-25-6981-pump-fun-sprint-net-61f798ac)

# Velocity Rider — Pump.fun Sprint: Net Profit on a Replay

A hot-launch rider bot that paper-trades pump.fun memecoins on a replay of
recorded Solana chain data, for make.fun's Pump.fun Sprint: Net Profit on a
Replay. It buys only coins whose early trade velocity marks them hot, sizes
0.20 SOL, and lets runners run with a wide trailing stop.

## Idea

Re-derived from the kit's dev window (1,222 coins):

- Early trade velocity predicts the peak. Coins with 120+ trades in their
  first 100 slots peak on average 2.05x their price at trade 60 (median
  1.50x, 90% reach +8%); 60–119 average 1.44x (median 1.06x); 20–59 average
  1.46x (median 1.13x); 0–19 average 1.32x (median 1.07x). Only the hot
  tier is a real edge, so only it is traded — and "hot" is velocity (120
  trades within 100 slots of creation), never a lifetime count.
- Hot coins reach their peak a median ~58 slots after trade 60, and their
  real SOL reserve at trade 60 is a median ~18 SOL, so a 0.20 SOL buy sits
  just under the 1%-of-real-reserve size cap.
- Winners must be allowed to run: the trailing stop arms only at +25% and
  trails 30% from the peak (measured on the dev window: a tight 10% trail
  cuts winners at +8–15% while losers still run to the stop). A −30% hard
  stop and a 3,000-slot hold cut the rest.
- Two things that look like safety but lose money on this window: exiting
  when the creator sells (net −0.25 SOL with it, +0.32 without — a dev
  taking some profit does not kill the coin), and entering on a lifetime
  trade count instead of velocity (slow accumulators are not hot).

## Dev result

`grade-local` on the kit's dev window (official grader, process driver):

- **Net PnL +0.669 SOL** (return 6.7%), 90% interval −0.11 … +1.59 SOL
- 74 fills over 37 coins, 37 round trips, win rate 51%, max drawdown 2.0%
- Fees 0.140 SOL curve + 0.008 SOL tx; at 2x fees net +0.515 SOL
- Guardrails met: 37 coins hold a round trip of at least 0.01 SOL,
  drawdown well under 50%
- Two executions reproduced byte for byte (deterministic)
- Honest caveat: the top 3 coins made 59% of the gains — this is a
  fat-tail game, and the final 6-hour window is fresh data, so the dev
  score is a guide, not a promise.

## Run it

The entrypoint is `main.ts` (Node 22, standard library only). It speaks the
agent-fun/replay/v2 protocol on stdin/stdout through the vendored shim
`vendor/makefun-bot.ts`. Grade it with the kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```
