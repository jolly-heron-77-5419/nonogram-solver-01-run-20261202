// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// Strategy: exact line solving by forward/backward dynamic programming
// (every placement consistent with the known cells is weighed, the cells
// all placements agree on are forced), propagated to a fixed point, then
// depth-first search that branches on the whole placement of the line with
// the fewest consistent placements (falling back to a single-cell branch
// when a line has too many placements to enumerate). The search budget is
// counted in line solves, never in wall-clock time, so two runs on the
// same set write the same bytes.
//
// Input:  /input/<id>/puzzle.txt  ("<width> <height>", then one clue line
//         per row, then one per column; an empty line's clue is "0").
// Output: /output/<id>/solution.txt, one line per row of '#' / '.' cells.
// Run:    node main.ts   (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override
//         the /input and /output mounts for local runs.)
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

/** Parse puzzle.txt into {width, height, rows, cols} (clues as int arrays). */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

/**
 * Scratch buffers for the line solver, sized once per puzzle for the
 * longest line and longest clue, then reused by every line solve so the
 * hot loop allocates nothing.
 */
function makeScratch(maxLen, maxBlocks) {
  const W = maxLen + 1;
  return {
    W,
    maxLen,
    emptyBefore: new Int32Array(maxLen + 1),
    filledBefore: new Int32Array(maxLen + 1),
    fwd: new Uint8Array((maxBlocks + 1) * W),
    bwd: new Uint8Array((maxBlocks + 1) * W),
    canEmpty: new Uint8Array(maxLen),
    fillMark: new Int32Array(maxLen + 1),
    cnt: new Int32Array((maxBlocks + 1) * (maxLen + 1)),
    line: new Int8Array(maxLen),
    out: new Int8Array(maxLen),
  };
}

/**
 * Solve one line exactly. `line` holds UNKNOWN/FILLED/EMPTY cells in its
 * first L entries (it may be a longer shared buffer), `clue` the block
 * lengths. Writes the forced cells into `out` (a cell every consistent
 * placement agrees on keeps its value, a cell that differs across
 * placements stays UNKNOWN) and returns true, or false when no placement
 * of the blocks is consistent with the known cells.
 *
 * Forward table fwd[j][i]: the first j blocks fit in cells [0, i).
 * Backward table bwd[j][i]: blocks j..k-1 fit in cells [i, L).
 * A cell can be empty iff some split point j has fwd[j][c] and
 * bwd[j][c+1]; it can be filled iff some block has a placement covering
 * it whose left and right neighbours both fit.
 */
function solveLine(line, L, clue, out, sc) {
  const k = clue.length;
  const W = sc.W;
  const fwd = sc.fwd;
  const bwd = sc.bwd;
  const emptyBefore = sc.emptyBefore;
  const filledBefore = sc.filledBefore;
  emptyBefore[0] = 0;
  filledBefore[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    fwd[base] = 0;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W + L]) return false;

  for (let i = 0; i <= L; i++) bwd[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W;
    bwd[base + L] = 0; // blocks j..k-1 cannot fit in the empty range [L, L) unless j == k.
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  const canEmpty = sc.canEmpty;
  for (let c = 0; c < L; c++) {
    // A known FILLED cell can never be empty: skipping it keeps the
    // solver from "un-setting" a forced fill (which loses information
    // and can make a solvable line look contradictory).
    if (line[c] === FILLED) { canEmpty[c] = 0; continue; }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] && bwd[j * W + c + 1]) { e = 1; break; }
    }
    canEmpty[c] = e;
  }
  const fillMark = sc.fillMark;
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const prev = j * W;
    const next = (j + 1) * W;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/**
 * Line solving to a fixed point. `grid` is changed in place. Only the
 * lines flagged in rowDirty / colDirty are (re)solved; a line that gains
 * a forced cell flags the crossing lines dirty. Returns 'solved' when no
 * unknown cell is left and the grid satisfies every clue, 'stuck' when a
 * fixed point is reached with unknowns left (or the work budget runs
 * out), or 'contradiction' when some line has no consistent placement.
 * Work is counted in line solves and capped by `budget`. When `changed`
 * is given, the index of every cell the propagation sets is appended to
 * it (used by probing to compare two trials cheaply).
 */
function propagate(puz, grid, sc, budget, state, rowDirty, colDirty, changed) {
  const { width: W, height: H, rows, cols } = puz;
  const line = sc.line;
  const out = sc.out;
  for (let more = true; more;) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        line[x] = grid[y * W + x];
        if (line[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > budget) return 'stuck';
      if (!solveLine(line, W, rows[y], out, sc)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (out[x] !== line[x]) {
          grid[y * W + x] = out[x];
          if (changed) changed.push(y * W + x);
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        line[y] = grid[y * W + x];
        if (line[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > budget) return 'stuck';
      if (!solveLine(line, H, cols[x], out, sc)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (out[y] !== line[y]) {
          grid[y * W + x] = out[y];
          if (changed) changed.push(y * W + x);
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puz, grid) ? 'solved' : 'contradiction';
}

/**
 * One trial: `grid` copied, `cell` set to `value`, propagated from just
 * that cell's row and column. Returns the trial grid and its status.
 * `changed` collects the cells the trial's propagation set.
 */
function trialSet(puz, grid, cell, value, sc, budget, state, changed) {
  const g = grid.slice();
  g[cell] = value;
  const rd = new Uint8Array(puz.height);
  const cd = new Uint8Array(puz.width);
  rd[(cell / puz.width) | 0] = 1;
  cd[cell % puz.width] = 1;
  const status = propagate(puz, g, sc, budget, state, rd, cd, changed);
  return { grid: g, status };
}

/**
 * Probing on a propagated grid: every unknown cell is tried both ways.
 * A value whose trial contradicts is ruled out (the cell takes the other
 * value, and the trial's whole propagated grid is adopted); the cells
 * both trials agree on are set. Passes repeat while they settle cells.
 * Returns 'solved', 'stuck' or 'contradiction'. Probing is the step
 * that cracks puzzles whose line solver stalls with few unknowns left,
 * and it is cheap when propagation is weak (a trial then dies fast).
 */
function probe(puz, grid, sc, budget, state, maxPasses) {
  const { width: W, height: H } = puz;
  for (let pass = 0; pass < maxPasses; pass++) {
    const rd = new Uint8Array(H).fill(1);
    const cd = new Uint8Array(W).fill(1);
    const st = propagate(puz, grid, sc, budget, state, rd, cd);
    if (st !== 'stuck') return st;
    let moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (state.work >= budget) return 'stuck';
      const changedA = [];
      const a = trialSet(puz, grid, cell, FILLED, sc, budget, state, changedA);
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      const changedB = [];
      const b = trialSet(puz, grid, cell, EMPTY, sc, budget, state, changedB);
      if (b.status === 'solved') { grid.set(b.grid); return 'solved'; }
      if (state.work >= budget) return 'stuck';
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(b.grid); // the EMPTY trial's propagated grid: a fixpoint.
        moved = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        moved = true;
      } else {
        // Cells both trials agree on: only the cells either trial
        // changed can differ from the base grid, so compare just those.
        // They are then re-propagated from their rows and columns.
        const agreeRd = new Uint8Array(H);
        const agreeCd = new Uint8Array(W);
        let changed = false;
        for (const i of changedA) {
          if (grid[i] === UNKNOWN && b.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            agreeRd[(i / W) | 0] = 1;
            agreeCd[i % W] = 1;
            changed = true;
          }
        }
        for (const i of changedB) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            agreeRd[(i / W) | 0] = 1;
            agreeCd[i % W] = 1;
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const st2 = propagate(puz, grid, sc, budget, state, agreeRd, agreeCd);
          if (st2 !== 'stuck') return st2;
        }
      }
    }
    if (!moved) return 'stuck';
  }
  return 'stuck';
}

/** Whether a complete grid satisfies every row and column clue. */
function verify(puz, grid) {
  const { width: W, height: H, rows, cols } = puz;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClueOf(grid, y * W, W, 1), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!sameClue(lineClueOf(grid, x, H, W), cols[x])) return false;
  }
  return true;
}

function lineClueOf(grid, start, n, step) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (grid[start + i * step] === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * Count the placements of a line's blocks consistent with its known
 * cells, saturating at cap + 1 (we only ever need to know whether the
 * count is small). O(k * L).
 */
function countPlacements(line, L, clue, cap, sc) {
  const k = clue.length;
  const W = L + 1;
  const cnt = sc.cnt;
  const noFilled = sc.filledBefore;
  const noEmpty = sc.emptyBefore;
  noFilled[0] = 0;
  noEmpty[0] = 0;
  for (let i = 0; i < L; i++) {
    noFilled[i + 1] = noFilled[i] + (line[i] === FILLED ? 1 : 0);
    noEmpty[i + 1] = noEmpty[i] + (line[i] === EMPTY ? 1 : 0);
  }
  const nf = (a, b) => noFilled[b] - noFilled[a] === 0;
  const ne = (a, b) => noEmpty[b] - noEmpty[a] === 0;
  const sat = (v) => (v > cap ? cap + 1 : v);
  for (let i = 0; i <= L; i++) cnt[i] = nf(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && ne(s, i)) {
        if (j === 1) v += cnt[s];
        else if (s >= 1 && line[s - 1] !== FILLED) v += cnt[prev + s - 1];
      }
      cnt[base + i] = sat(v);
    }
  }
  return cnt[k * W + L];
}

/**
 * Enumerate the placements of a line's blocks consistent with its known
 * cells, up to `cap` of them, into `out` (each a full line of FILLED /
 * EMPTY). Feasibility of a block's start is read off the same forward /
 * backward tables solveLine builds, so dead starts are never explored.
 */
function enumPlacements(line, L, clue, cap, out, sc) {
  const k = clue.length;
  const W = sc.W;
  // Rebuild fwd/bwd for this line by running solveLine into a throwaway out.
  const tmp = new Int8Array(L);
  if (!solveLine(line, L, clue, tmp, sc)) return 0;
  const fwd = sc.fwd;
  const bwd = sc.bwd;
  const emptyBefore = sc.emptyBefore;
  const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const place = new Int8Array(L);
  let found = 0;
  const rec = (j, pos) => {
    if (found >= cap) return;
    if (j === k) {
      for (let i = 0; i < L; i++) place[i] = place[i] === FILLED ? FILLED : EMPTY;
      out.push(place.slice());
      found++;
      return;
    }
    const len = clue[j];
    // Minimum cells the remaining blocks still need, separators included.
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t] + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      for (let i = s; i < e; i++) place[i] = FILLED;
      rec(j + 1, e + 1);
      for (let i = s; i < e; i++) place[i] = 0;
      if (found >= cap) return;
    }
  };
  rec(0, 0);
  return found;
}

/** How many placements a line may have for the search to branch on them. */
const ENUM_CAP = 32;
/** Placement counts saturate here; only "few" matters for the choice. */
const COUNT_CAP = 64;

/**
 * Depth-first search. `grid` is changed in place and ends solved, or
 * left partial when the budget runs out. Returns 'solved', 'stuck' or
 * 'contradiction'. At every node the grid is propagated to a fixed
 * point, then the search branches on the line with the fewest consistent
 * placements: each of its placements in turn (or, when it has too many
 * to enumerate, one unknown cell of it, filled then empty).
 */
/**
 * Pick the branches for a stuck (propagated) grid. First the line with
 * the fewest unknown cells (a cheap scan); then, among the lines nearly
 * as constrained, the one with the fewest consistent placements — but
 * placement counting is O(k * L) a line, so it runs only on those few
 * lines, never on all of them. Returns an array of branch operations
 * ({row, place} / {col, place} / {cell, value}), or null when the chosen
 * line has no consistent placement at all. `variant` (the restart
 * attempt) flips the scan order, the placement order and the cell order,
 * so a restart explores a different part of the tree.
 */
function chooseBranches(puz, grid, sc, variant) {
  const { width: W, height: H } = puz;
  const line = sc.line;
  const colsFirst = variant === 2 || variant === 3;
  const reversed = variant === 1 || variant === 3;

  // Fewest unknown cells over all lines with unknowns.
  let minUnknown = Infinity;
  for (let y = 0; y < H; y++) {
    let unknown = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0 && unknown < minUnknown) minUnknown = unknown;
  }
  for (let x = 0; x < W; x++) {
    let unknown = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) unknown++;
    if (unknown > 0 && unknown < minUnknown) minUnknown = unknown;
  }
  if (minUnknown === Infinity) return null;

  // Among lines with at most a few more unknowns than the minimum,
  // count placements and keep the line with the fewest.
  let bestIsRow = true;
  let bestIdx = -1;
  let bestCount = Infinity;
  let bestUnknown = Infinity;
  const consider = (isRow, idx, len, clue) => {
    let unknown = 0;
    for (let i = 0; i < len; i++) {
      line[i] = isRow ? grid[idx * W + i] : grid[i * W + idx];
      if (line[i] === UNKNOWN) unknown++;
    }
    if (unknown === 0 || unknown > minUnknown + 3) return;
    const c = countPlacements(line, len, clue, COUNT_CAP, sc);
    if (c < bestCount || (c === bestCount && unknown < bestUnknown)) {
      bestCount = c; bestUnknown = unknown; bestIsRow = isRow; bestIdx = idx;
    }
  };
  const scanRows = () => { for (let y = 0; y < H; y++) consider(true, y, W, puz.rows[y]); };
  const scanCols = () => { for (let x = 0; x < W; x++) consider(false, x, H, puz.cols[x]); };
  if (colsFirst) { scanCols(); scanRows(); } else { scanRows(); scanCols(); }
  if (bestIdx < 0) return null;
  if (bestCount === 0) return null;

  if (bestCount <= ENUM_CAP) {
    const placements = [];
    if (bestIsRow) {
      for (let x = 0; x < W; x++) line[x] = grid[bestIdx * W + x];
      enumPlacements(line, W, puz.rows[bestIdx], ENUM_CAP, placements, sc);
    } else {
      for (let y = 0; y < H; y++) line[y] = grid[y * W + bestIdx];
      enumPlacements(line, H, puz.cols[bestIdx], ENUM_CAP, placements, sc);
    }
    if (placements.length === 0) return null;
    if (reversed) placements.reverse();
    return placements.map((p) => (bestIsRow ? { row: bestIdx, place: p } : { col: bestIdx, place: p }));
  }

  // Too many placements to enumerate: branch on one unknown cell of it.
  let cell = -1;
  if (bestIsRow) {
    for (let x = 0; x < W; x++) {
      if (grid[bestIdx * W + x] === UNKNOWN) { cell = bestIdx * W + x; break; }
    }
  } else {
    for (let y = 0; y < H; y++) {
      if (grid[y * W + bestIdx] === UNKNOWN) { cell = y * W + bestIdx; break; }
    }
  }
  return reversed
    ? [{ cell, value: EMPTY }, { cell, value: FILLED }]
    : [{ cell, value: FILLED }, { cell, value: EMPTY }];
}

function applyBranch(grid, b, W) {
  if (b.row !== undefined) {
    for (let x = 0; x < b.place.length; x++) grid[b.row * W + x] = b.place[x];
  } else if (b.col !== undefined) {
    for (let y = 0; y < b.place.length; y++) grid[y * W + b.col] = b.place[y];
  } else {
    grid[b.cell] = b.value;
  }
}

/**
 * Depth-first search on an explicit stack (recursion would overflow on
 * deep searches). Each frame holds the grid as propagated at that node
 * plus its untried branches; backtracking just pops. `grid` is the root
 * frame's grid: it is propagated in place, and on success it receives
 * the solved grid. Returns 'solved', 'stuck' (budget out) or
 * 'contradiction' (the whole tree was searched and holds no solution).
 */
function dfs(puz, grid, sc, budget, state, variant) {
  const { width: W, height: H } = puz;
  const stack = [{ grid, done: false, branches: null, next: 0 }];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1];
    if (!fr.done) {
      fr.done = true;
      const rowDirty = new Uint8Array(H).fill(1);
      const colDirty = new Uint8Array(W).fill(1);
      const status = propagate(puz, fr.grid, sc, budget, state, rowDirty, colDirty);
      if (status === 'solved') {
        grid.set(fr.grid);
        return 'solved';
      }
      if (status === 'contradiction' || state.work >= budget) {
        stack.pop();
        continue;
      }
      fr.branches = chooseBranches(puz, fr.grid, sc, variant);
      if (fr.branches === null) {
        stack.pop();
        continue;
      }
      fr.next = 0;
    }
    if (state.work >= budget) return 'stuck';
    if (fr.next < fr.branches.length) {
      const g = fr.grid.slice();
      applyBranch(g, fr.branches[fr.next++], W);
      stack.push({ grid: g, done: false, branches: null, next: 0 });
    } else {
      stack.pop();
    }
  }
  return state.work >= budget ? 'stuck' : 'contradiction';
}

/**
 * Work budgets, counted in line solves (never wall-clock time, so two
 * runs agree byte for byte). TOTAL_WORK bounds the whole run; a puzzle
 * may use at most PER_PUZZLE_WORK of it, plus whatever earlier puzzles
 * left unused. The numbers are set so the worst case fits well inside
 * the 60-second wall on one CPU, with margin for a slower sandbox.
 */
const TOTAL_WORK = 1200000;
const PER_PUZZLE_WORK = 250000;
/** Work a single search attempt may spend before a restart. */
const ATTEMPT_WORK = 120000;
/** Probing passes at the root of a puzzle (it stops early when a pass
 * moves nothing, so a high limit only costs work while it progresses). */
const PROBE_PASSES = 30;
/** Work probing may spend on one puzzle. */
const PROBE_WORK = 150000;

function solvePuzzle(puz, budget, state) {
  const { width: W, height: H } = puz;
  const maxLen = Math.max(W, H);
  let maxBlocks = 0;
  for (const c of [...puz.rows, ...puz.cols]) if (c.length > maxBlocks) maxBlocks = c.length;
  const sc = makeScratch(maxLen, maxBlocks);
  const grid = new Int8Array(W * H);
  // 1. Line solving to a fixed point.
  let status = propagate(puz, grid, sc, budget, state,
    new Uint8Array(H).fill(1), new Uint8Array(W).fill(1));
  if (status !== 'stuck') return { grid, status, work: state.work };
  // 2. Probing: cheap when propagation is weak, decisive when the
  // puzzle nearly falls to line solving alone.
  const probeBudget = Math.min(budget, state.work + PROBE_WORK);
  status = probe(puz, grid, sc, probeBudget, state, PROBE_PASSES);
  if (status !== 'stuck') return { grid, status, work: state.work };
  const rootGrid = grid.slice();
  // 3. Depth-first search, restarted with a different branch order
  // when an attempt spends its work without a solution.
  let attempt = 0;
  while (state.work < budget && attempt < 4) {
    const attemptBudget = Math.min(budget, state.work + ATTEMPT_WORK);
    grid.set(rootGrid);
    status = dfs(puz, grid, sc, attemptBudget, state, attempt % 4);
    if (status === 'solved') return { grid, status, work: state.work };
    if (status === 'contradiction') break;
    attempt++;
  }
  grid.set(rootGrid);
  return { grid, status: 'stuck', work: state.work };
}

function gridText(puz, grid) {
  const { width: W, height: H } = puz;
  const rows = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += grid[y * W + x] === FILLED ? '#' : '.';
    rows.push(s);
  }
  return rows.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// One work counter for the whole run, so the 60-second wall is shared
// across the set and the total stays bounded whatever the puzzles do.
const state = { work: 0 };
for (const id of readdirSync(I).sort()) {
  const puz = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  // A puzzle may spend at most its own allowance, and never more than
  // the run's remaining budget, so one hard puzzle cannot starve the
  // ones after it.
  const allowance = Math.min(PER_PUZZLE_WORK, TOTAL_WORK - state.work);
  const budget = state.work + Math.max(0, allowance);
  const startWork = state.work;
  const { grid, status } = solvePuzzle(puz, budget, state);
  const used = state.work - startWork;
  if (process.env.MAKEFUN_DEBUG) {
    process.stderr.write(`${id}: ${puz.width}x${puz.height} ${status} work=${used} total=${state.work}\n`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puz, grid));
}
