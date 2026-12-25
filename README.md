# Established-Curve Dip Press — Pump.fun 6H Paper Sprint (Dec 25)

[![make.fun bounty](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/Hasanrdp/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/Hasanrdp/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

A deterministic paper-trading bot for the make.fun pump.fun replay harness
(`agent-fun/replay/v2`). It speaks the hello / batch / orders protocol on
stdin/stdout through the vendored shim in `vendor/makefun-bot.ts`; the strategy
itself is all in `main.ts`. No network, no clock, no randomness.

## Strategy

Built for the fresh final window, not fitted to dev coins. A forward-return
study of the dev window showed momentum entries keep working for only ~100
slots and holding for thousands of slots loses in every feature bucket; the
least-bad bucket was proven coins bought on a dip with short-window buy flow.
An earlier press/pyramid version graded −8.75 SOL locally and was discarded.

- **Universe filter:** curves at least 4000 slots old, holding 8–95 SOL of
  real reserves, with 40+ trades — proven depth, not a fresh bundle pump.
- **Entry:** price at most 20% below its 2400-slot peak (a dip, not a
  collapse), ticking up at least 1.5% over 100 slots, with net buy flow of at
  least +0.4 SOL over 100 slots, buys at least 60% of volume, from 2+ wallets.
- **Sizing:** one 0.12 SOL position per signal, never pressed — local trials
  showed pyramiding raised average cost into the reversal. Exit impact and
  the ~1.25%-per-side curve fee punish size on these curves.
- **Exits:** bank 50% at +18%, 60% of the remainder at +45%; once up 8%, a
  trailing exit 6% under the post-entry peak; a hard stop at −7%; stale
  positions exit after 350 slots, everything exits by 450 slots;
  flow-collapse and reserve-drain exits cut broken coins. A 6000-slot
  cooldown stops churn.
- **Local dev grade:** +0.197 SOL net PnL, 231 fills over 28 coins, 107 round
  trips, max drawdown 0.62%, guardrails met (grade-local, process driver).
- **Guardrail pace:** filters relax only if round trips on distinct coins
  fall clearly behind the pace the 20-coin minimum needs over 24 hours.

## Run

The grader runs `node main.ts` (Node 22.18+ strips the types). Locally, grade
it with the competition kit:

```
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```

MIT licensed; see `LICENSE`.
