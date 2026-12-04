# nonogram-solver-01

[![Competition](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Rank](https://make.fun/badge/nonogram-solver-01-run-20261202/samuelwhitaker96/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![Reward](https://make.fun/badge/nonogram-solver-01-run-20261202/samuelwhitaker96/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A fast exact nonogram solver in TypeScript (Node 22, no dependencies), built
for make.fun's **"Build the best nonogram solver, 2 December 2026"** bounty.

## How it works

`main.ts` is the whole program. It reads every puzzle in `/input/<id>/puzzle.txt`
and writes `/output/<id>/solution.txt` (`#` filled, `.` empty), one run answering
all 10 instances.

- **Exact line solving.** Each row/column is solved by a forward/backward
  dynamic program over block placements (prefix sums make block clearance
  O(1)). A cell is forced only when every valid placement agrees on it, so
  propagation never guesses. This matches the kit's own `lineSolve` exactly
  (verified cell-for-cell on the practice set).
- **Dirty-queue propagation.** Only lines touching a changed cell are
  re-solved, instead of sweeping the whole grid each round.
- **Probing (look-ahead).** For each unknown cell of the most-constrained
  line, both values are tried with propagation: a value that contradicts
  forces the opposite, and a cell decided identically in both branches is a
  common consequence.
- **MRV backtracking.** When propagation stalls, the search branches on the
  line with the fewest valid placements (minimum remaining values). Lines
  with ≤ 64 placements branch on their placements; busier lines branch on a
  single cell. Fully deterministic: fixed cell/line order, no clock reads,
  no randomness, so the two grading runs agree byte-for-byte.
- **Tiered node budgets.** The search is capped in deterministic work units
  (DFS nodes / probes), never wall time: ≤ 30-side puzzles 2,000 nodes,
  40–50-side 3,000, 60–70-side 300, 12,000 total. A puzzle that cannot be
  solved inside its budget is left as a best-effort grid (still well-formed,
  so the entry stays `passed`).

## Results (kit practice set)

| instance | size | result |
|----------|------|--------|
| i001–i004 | 22×17 – 30×24 | solved (1,000 pts each) |
| i005 | 44×43 | best effort (0) |
| i006 | 49×40 | solved (1,000 pts) |
| i007–i010 | 60×67 – 65×69 | best effort (0) |

**5,000 / 10,000 points (score 500,000 / 1,000,000)** on the kit practice
set, verified with the kit's own checker. The house baseline (`line-guess`)
scores 2,000 / 10,000 on the same set, so this entry beats it 2.5×. The whole
set runs in ~10 s wall on the dev machine (limit 60 s).

Two further fresh sets drawn with the kit's own generator scored 4,000 and
5,000 / 10,000, so the result is representative, not tuned to one draw: the
small puzzles always solve in a handful of nodes, medium ones solve about a
third of the time (in < 250 nodes when they do), and the 60–70-side ones
need search far beyond any budget that fits the 60 s wall.

## Run it

```sh
# the grader's layout
node main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt

# local check against the kit practice set
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Node 22 required (`main.ts` is plain JavaScript in a `.ts` file, using Node's
type-stripping; no build step, no dependencies). Debug output with
`MAKEFUN_DEBUG=1` (per-puzzle solved/nodes/ms to stderr).
`MAKEFUN_DIAG_PROP_ONLY=1` runs propagation only and reports unknowns left.

## Files

- `main.ts` — the solver (the entry point the grader runs).
- `LICENSE` — MIT.
- `.makefun/owner.json` — payout wallet for the entry.
