# Nonogram Solver

A fast, deterministic nonogram (paint-by-numbers) solver for the
make.fun bounty **nonogram-solver-01-run-20261202**. It answers all ten
puzzles of a set in one run, within the 60-second wall, and writes the
same bytes on every run.

## How it works

1. **Exact line solving.** Each row and column is solved by
   forward/backward dynamic programming over its block placements: a
   cell is forced only when every placement consistent with the known
   cells agrees on it. Solved lines are propagated to a fixed point
   with dirty-line tracking.
2. **Probing.** Every unknown cell is tried both ways; a value whose
   trial contradicts is ruled out, and the cells both trials agree on
   are set. Passes repeat while they settle cells. This is the step
   that cracks puzzles whose line solver stalls with few unknowns left.
3. **Depth-first search.** The search branches on the whole placement
   of the line with the fewest consistent placements (falling back to a
   single-cell branch when a line has too many placements to enumerate),
   on an explicit stack so deep searches cannot overflow. A search that
   spends its work allowance restarts with a different branch order.
4. **Work budgets, not the clock.** All budgets are counted in line
   solves, never in wall-clock time, so two runs on the same set write
   byte-identical outputs. The whole run is capped so it fits well
   inside the 60-second wall on one CPU.

## Running it

```
node main.ts
```

Reads `/input/<id>/puzzle.txt` and writes
`/output/<id>/solution.txt` (`#` filled, `.` empty, one line a row).
For a local run, set `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`.
`MAKEFUN_DEBUG=1` prints each puzzle's status and work to stderr.

## Results on the practice set

| puzzle | size | result |
|--------|------|--------|
| i001 | 22x17 | solved |
| i002 | 23x20 | solved |
| i003 | 30x24 | solved |
| i004 | 26x21 | solved |
| i005 | 44x43 | solved |
| i006 | 49x40 | solved |
| i007–i010 | 60–70 a side | answered (partial grid) |

Practice score **600,000 / 1,000,000** (house baseline: 200,000),
in about 26 seconds on one CPU. The four largest puzzles are drawn
loose enough that line solving settles almost nothing, so they are
answered with the best partial grid the search reaches within budget
rather than left blank: every instance is always answered in the
stated format.

## License

MIT License, see [LICENSE](LICENSE).
