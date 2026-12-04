// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// One program answers a whole set (10 instances) in one run.
// Method: exact line solving by forward/backward DP over block placements,
// iterated to a fixed point, then deterministic depth-first search that
// branches on the line with the fewest consistent placements (cell branch
// fallback when a line has too many placements). No clock reads, no
// randomness: the same input always yields the same bytes.
// Usage (grader): node /bot/main.ts   (reads /input/<id>/puzzle.txt,
// writes /output/<id>/solution.txt)
// Local: MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// Search budget, counted in deterministic work units (DFS nodes / probes),
// never time, so the two grading runs agree byte-for-byte. The per-puzzle
// budget is tiered by size, from measured behaviour on the practice set and
// two fresh generated sets (30 puzzles): small (<=30) always solve in a
// handful of nodes; medium (40-50) either solve in <250 nodes or need
// >>4000; large (60-70) never solved in 12 tries at 4000 nodes. So medium
// gets enough to catch the easy ones and large fails fast instead of eating
// the 60 s wall.
const TOTAL_NODE_BUDGET = 12000;
function perPuzzleBudget(w, h) {
  const m = Math.max(w, h);
  if (m <= 30) return 2000;
  if (m <= 50) return 3000;
  return 300;
}
const PLACEMENT_ENUM_LIMIT = 64; // enumerate a line's placements only when few;
// a line with many placements branches on ONE cell instead (2 children),
// which prunes far better than fanning out into thousands of placements.
const PLACEMENT_COUNT_CAP = PLACEMENT_ENUM_LIMIT + 1; // count is exact whenever <= the enum limit

let nodesUsed = 0;

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => {
    const t = (l ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < h; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < w; x++) cols.push(clue(lines[1 + h + x]));
  return { w, h, rows, cols };
}

// ---------------------------------------------------------------------------
// Line solving. vals: Int8Array length n with -1/0/1. clue: block lengths.
// Returns: 0 = contradiction, 1 = no change, 2 = changed (out updated).
// out is a scratch Int8Array of length n; forced cells are written into vals.
// ---------------------------------------------------------------------------
function lineSolve(vals, clue, n, g, h, prefNotEmpty, prefNotFilled, diff) {
  const K = clue.length;
  // prefix sums: prefNotEmpty[i] = #cells in [0,i) that are not EMPTY (i.e. FILLED or UNKNOWN)
  // prefNotFilled[i] = #cells in [0,i) that are not FILLED
  prefNotEmpty[0] = 0;
  prefNotFilled[0] = 0;
  for (let i = 0; i < n; i++) {
    prefNotEmpty[i + 1] = prefNotEmpty[i] + (vals[i] !== EMPTY ? 1 : 0);
    prefNotFilled[i + 1] = prefNotFilled[i] + (vals[i] !== FILLED ? 1 : 0);
  }
  const blockClear = (s, L) => prefNotEmpty[s + L] - prefNotEmpty[s] === L; // no EMPTY inside
  const gapClear = (s, L) => prefNotFilled[s + L] - prefNotFilled[s] === L; // no FILLED inside

  // g[i][k]: first k blocks fit in first i cells. Index i*(K+1)+k.
  const W = K + 1;
  const gidx = (i, k) => i * W + k;
  for (let k = 0; k <= K; k++) g[gidx(0, k)] = k === 0 ? 1 : 0;
  for (let i = 1; i <= n; i++) {
    g[gidx(i, 0)] = (g[gidx(i - 1, 0)] && vals[i - 1] !== FILLED) ? 1 : 0;
    for (let k = 1; k <= K; k++) {
      let ok = 0;
      if (g[gidx(i - 1, k)] && vals[i - 1] !== FILLED) ok = 1;
      if (!ok) {
        const L = clue[k - 1];
        if (i - L >= 0 && blockClear(i - L, L) && (i - L === 0 || vals[i - L - 1] !== FILLED)) {
          const prev = i - L - 1;
          if ((prev < 0 && k - 1 === 0) || (prev >= 0 && g[gidx(prev, k - 1)])) ok = 1;
        }
      }
      g[gidx(i, k)] = ok;
    }
  }
  if (!g[gidx(n, K)]) return 0;

  // h[i][k]: blocks k..K-1 fit in cells [i, n). Index i*(K+1)+k.
  for (let k = 0; k <= K; k++) h[gidx(n, k)] = k === K ? 1 : 0;
  for (let i = n - 1; i >= 0; i--) {
    h[gidx(i, K)] = (h[gidx(i + 1, K)] && vals[i] !== FILLED) ? 1 : 0;
    for (let k = K - 1; k >= 0; k--) {
      let ok = 0;
      if (h[gidx(i + 1, k)] && vals[i] !== FILLED) ok = 1;
      if (!ok) {
        const L = clue[k];
        if (i + L <= n && blockClear(i, L) && (i + L >= n || vals[i + L] !== FILLED)) {
          const rest = i + L >= n ? n : i + L + 1;
          if (h[gidx(rest, k + 1)]) ok = 1;
        }
      }
      h[gidx(i, k)] = ok;
    }
  }

  // canFill[j]: cell j is covered by some valid placement of some block.
  // Enumerate every valid (block, start) once and mark its range with a
  // difference array: O(n*K) for the whole line instead of O(n^2*K).
  // NOTE: the blocks before b must fit in [0, s-1) — g[s-1][b], not g[s][b]:
  // g[s][b] lets the last earlier block end at s-1, adjacent to block b with
  // no gap, which admits phantom placements and under-forces cells.
  diff.fill(0, 0, n + 1);
  for (let b = 0; b < K; b++) {
    const L = clue[b];
    for (let s = 0; s + L <= n; s++) {
      if (s === 0 ? b !== 0 : !g[gidx(s - 1, b)]) continue;
      if (s > 0 && vals[s - 1] === FILLED) continue;
      if (!blockClear(s, L)) continue;
      if (s + L < n && vals[s + L] === FILLED) continue;
      if (s + L >= n) {
        if (b + 1 !== K) continue;
      } else if (!h[gidx(s + L + 1, b + 1)]) continue;
      diff[s] += 1;
      diff[s + L] -= 1;
    }
  }
  let changed = false;
  let running = 0;
  for (let j = 0; j < n; j++) {
    running += diff[j];
    if (vals[j] !== UNKNOWN) continue;
    const canFill = running > 0;
    // can cell j be empty? some split m: first m blocks in [0, j), rest in [j+1, n).
    let canEmpty = false;
    for (let m = 0; m <= K; m++) {
      if (g[gidx(j, m)] && h[gidx(j + 1, m)]) { canEmpty = true; break; }
    }
    if (!canFill && !canEmpty) return 0;
    if (!canFill) { vals[j] = EMPTY; changed = true; }
    else if (!canEmpty) { vals[j] = FILLED; changed = true; }
  }
  return changed ? 2 : 1;
}

// Count consistent placements of a line, capped at cap. Returns 0 on contradiction.
function countPlacements(vals, clue, n, cap, cgBuf, pneBuf) {
  const K = clue.length;
  const W = K + 1;
  const cg = cgBuf ? cgBuf.subarray(0, (n + 1) * W) : new Float64Array((n + 1) * W);
  const idx = (i, k) => i * W + k;
  cg.fill(0, 0, (n + 1) * W);
  cg[idx(0, 0)] = 1;
  // prefix: number of non-EMPTY cells up to i, to test block clearance in O(1)
  const pne = pneBuf ? pneBuf.subarray(0, n + 1) : new Int32Array(n + 1);
  for (let i = 0; i < n; i++) pne[i + 1] = pne[i] + (vals[i] !== EMPTY ? 1 : 0);
  const blockClear = (s, L) => pne[s + L] - pne[s] === L;
  for (let i = 1; i <= n; i++) {
    cg[idx(i, 0)] = (cg[idx(i - 1, 0)] > 0 && vals[i - 1] !== FILLED) ? cg[idx(i - 1, 0)] : 0;
    if (cg[idx(i, 0)] > cap) cg[idx(i, 0)] = cap;
    for (let k = 1; k <= K; k++) {
      let c = 0;
      if (cg[idx(i - 1, k)] > 0 && vals[i - 1] !== FILLED) c += cg[idx(i - 1, k)];
      const L = clue[k - 1];
      if (i - L >= 0 && blockClear(i - L, L) && (i - L === 0 || vals[i - L - 1] !== FILLED)) {
        const prev = i - L - 1;
        c += (prev < 0 ? (k - 1 === 0 ? 1 : 0) : cg[idx(prev, k - 1)]);
      }
      cg[idx(i, k)] = c > cap ? cap : c;
    }
  }
  return cg[idx(n, K)];
}

// Enumerate all placements of a line consistent with vals (call only when
// count is small). Each placement is an array of block start positions.
function enumPlacements(vals, clue, n, out) {
  const K = clue.length;
  const starts = new Array(K);
  const rec = (b, pos) => {
    if (b === K) { out.push(starts.slice()); return; }
    const L = clue[b];
    // latest start: leave room for remaining blocks + gaps
    let rem = 0;
    for (let r = b + 1; r < K; r++) rem += clue[r] + 1;
    const last = n - L - rem;
    for (let s = pos; s <= last; s++) {
      if (s > 0 && vals[s - 1] === FILLED) continue;
      let ok = true;
      for (let c = s; c < s + L; c++) if (vals[c] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (s + L < n && vals[s + L] === FILLED) continue;
      // every FILLED cell before s must be covered by an earlier block:
      // check cells [pos, s): they must all be EMPTY (not FILLED), else uncovered
      for (let c = pos; c < s; c++) if (vals[c] === FILLED) { ok = false; break; }
      if (!ok) continue;
      starts[b] = s;
      rec(b + 1, s + L + 1);
    }
  };
  rec(0, 0);
  // a placement is valid only if every FILLED cell is covered: the check above
  // ensures cells before each block start are not FILLED, but cells after the
  // last block also need checking.
  return out.filter((st) => {
    const covered = new Uint8Array(n);
    for (let b = 0; b < K; b++) for (let c = st[b]; c < st[b] + clue[b]; c++) covered[c] = 1;
    for (let c = 0; c < n; c++) if (vals[c] === FILLED && !covered[c]) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Puzzle solver
// ---------------------------------------------------------------------------
class Puzzle {
  constructor(w, h, rowClues, colClues) {
    this.w = w;
    this.h = h;
    this.rowClues = rowClues;
    this.colClues = colClues;
    this.grid = new Int8Array(w * h).fill(UNKNOWN);
    // scratch buffers reused by lineSolve
    const maxN = Math.max(w, h);
    const maxK = Math.max(0, ...rowClues.map((c) => c.length), ...colClues.map((c) => c.length));
    this.g = new Uint8Array((maxN + 1) * (maxK + 1));
    this.hb = new Uint8Array((maxN + 1) * (maxK + 1));
    this.pne = new Int32Array(maxN + 1);
    this.pnf = new Int32Array(maxN + 1);
    this.lineBuf = new Int8Array(maxN);
    this.diffBuf = new Int32Array(maxN + 1);
    this.countBuf = new Float64Array((maxN + 1) * (maxK + 1));
    this.pneBuf = new Int32Array(maxN + 1);
    this.rowDirty = new Uint8Array(h);
    this.colDirty = new Uint8Array(w);
    this.rowDirty.fill(1);
    this.colDirty.fill(1);
    this.unknownIdx = new Int32Array(maxN);
    this.nodes = 0;
  }

  dirtyAll() {
    this.rowDirty.fill(1);
    this.colDirty.fill(1);
  }

  // Mark the lines touching the given cells dirty (cells: flat grid indices).
  dirtyCells(cells) {
    for (const c of cells) {
      this.rowDirty[(c / this.w) | 0] = 1;
      this.colDirty[c % this.w] = 1;
    }
  }

  clone() {
    const p = new Puzzle(this.w, this.h, this.rowClues, this.colClues);
    p.grid.set(this.grid);
    p.nodes = this.nodes;
    p.nodeLimit = this.nodeLimit;
    // the parent is at a fixpoint when cloned: nothing is dirty yet.
    p.rowDirty.fill(0);
    p.colDirty.fill(0);
    return p;
  }

  get(x, y) { return this.grid[y * this.w + x]; }
  set(x, y, v) { this.grid[y * this.w + x] = v; }

  isSolved() {
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) return false;
    return true;
  }

  // Probing (look-ahead): for each unknown cell of the most-constrained
  // line, try both values with propagation. A value that contradicts forces
  // the opposite; a cell decided the same way in both branches is forced too
  // (common consequence). This catches interactions that single-line solving
  // misses. Deterministic: fixed cell order, no clock, no randomness.
  // Returns false on contradiction, true otherwise. Each probe counts as a
  // work unit against the node budget.
  probe() {
    for (let round = 0; round < 40; round++) {
      if (!this.propagate()) return false;
      if (this.isSolved()) return true;
      const line = this.mostConstrainedLine();
      if (!line) return true; // no line constrains anything: nothing to probe
      // collect the line's unknown cells in index order
      const cells = [];
      if (line.isRow) {
        const base = line.index * this.w;
        for (let x = 0; x < this.w; x++) if (this.grid[base + x] === UNKNOWN) cells.push(base + x);
      } else {
        for (let y = 0; y < this.h; y++) {
          const c = y * this.w + line.index;
          if (this.grid[c] === UNKNOWN) cells.push(c);
        }
      }
      if (cells.length === 0) return true;
      const forced = new Map(); // flat index -> value
      for (const c of cells) {
        if (nodesUsed > this.nodeLimit || nodesUsed > TOTAL_NODE_BUDGET) return true;
        const grids = [];
        let contradiction = 0; // bitmask: 1 = FILLED contradicts, 2 = EMPTY contradicts
        for (const v of [FILLED, EMPTY]) {
          const child = this.clone();
          child.set(c % this.w, (c / this.w) | 0, v);
          child.dirtyCells([c]);
          nodesUsed++;
          if (!child.propagate()) {
            contradiction |= v === FILLED ? 1 : 2;
          } else {
            grids.push(child.grid);
          }
        }
        if (contradiction === 1) forced.set(c, EMPTY);
        else if (contradiction === 2) forced.set(c, FILLED);
        else if (contradiction === 0 && grids.length === 2) {
          // common consequences: cells decided identically in both branches
          for (let i = 0; i < this.grid.length; i++) {
            if (this.grid[i] === UNKNOWN && grids[0][i] !== UNKNOWN && grids[0][i] === grids[1][i]) {
              forced.set(i, grids[0][i]);
            }
          }
        } else if (contradiction === 3) {
          return false; // both values contradict: puzzle unsolvable
        }
      }
      if (forced.size === 0) return true;
      const changed = [];
      for (const [c, v] of forced) {
        if (this.grid[c] === UNKNOWN) { this.grid[c] = v; changed.push(c); }
      }
      if (changed.length === 0) return true;
      this.dirtyCells(changed);
    }
    return true;
  }
  // this.rowDirty / this.colDirty hold the work set on entry and are all
  // clear on a clean return. Returns false on contradiction.
  propagate() {
    const rowDirty = this.rowDirty;
    const colDirty = this.colDirty;
    for (;;) {
      let any = false;
      for (let y = 0; y < this.h; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        const base = y * this.w;
        const vals = this.grid.subarray(base, base + this.w);
        let nu = 0;
        for (let i = 0; i < this.w; i++) if (vals[i] === UNKNOWN) this.unknownIdx[nu++] = i;
        if (nu === 0) continue;
        const r = lineSolve(vals, this.rowClues[y], this.w, this.g, this.hb, this.pne, this.pnf, this.diffBuf);
        if (r === 0) return false;
        if (r === 2) {
          any = true;
          for (let k = 0; k < nu; k++) {
            const i = this.unknownIdx[k];
            if (vals[i] !== UNKNOWN) colDirty[i] = 1;
          }
        }
      }
      for (let x = 0; x < this.w; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        const buf = this.lineBuf;
        let nu = 0;
        for (let y = 0; y < this.h; y++) {
          buf[y] = this.grid[y * this.w + x];
          if (buf[y] === UNKNOWN) this.unknownIdx[nu++] = y;
        }
        if (nu === 0) continue;
        const r = lineSolve(buf, this.colClues[x], this.h, this.g, this.hb, this.pne, this.pnf, this.diffBuf);
        if (r === 0) return false;
        if (r === 2) {
          any = true;
          for (let k = 0; k < nu; k++) {
            const y = this.unknownIdx[k];
            if (buf[y] !== UNKNOWN) {
              this.grid[y * this.w + x] = buf[y];
              rowDirty[y] = 1;
            }
          }
        }
      }
      if (!any) break;
    }
    return true;
  }

  // Find an unsolved line with the fewest unknown cells (cheap proxy for the
  // most constrained line); count its placements exactly to decide the branch.
  // Returns {isRow, index, count} or null when no line has unknown cells.
  // Minimum-remaining-values: pick the unsolved line with the fewest valid
  // placements. Counts are capped at the current best, so a line that cannot
  // beat the incumbent costs only a capped DP; stop early at 2 (the minimum
  // possible for an unsolved line — a 1-placement line is already forced).
  mostConstrainedLine() {
    let best = null;
    let bestCount = Infinity;
    const consider = (isRow, index) => {
      if (bestCount === 2) return;
      let vals, clue, n;
      if (isRow) {
        vals = this.grid.subarray(index * this.w, (index + 1) * this.w);
        clue = this.rowClues[index]; n = this.w;
      } else {
        const buf = this.lineBuf;
        for (let y = 0; y < this.h; y++) buf[y] = this.grid[y * this.w + index];
        vals = buf; clue = this.colClues[index]; n = this.h;
      }
      let unknown = 0;
      for (let i = 0; i < n; i++) if (vals[i] === UNKNOWN) unknown++;
      if (unknown === 0) return;
      const cap = bestCount === Infinity ? PLACEMENT_COUNT_CAP : bestCount;
      const count = countPlacements(vals, clue, n, cap, this.countBuf, this.pneBuf);
      if (count === 0) { best = { isRow, index, count: 0 }; bestCount = 0; return; }
      if (count < bestCount) { bestCount = count; best = { isRow, index, count }; }
    };
    for (let y = 0; y < this.h; y++) consider(true, y);
    for (let x = 0; x < this.w; x++) consider(false, x);
    return best;
  }

  // Depth-first search with propagation. Returns true when solved.
  // Budget is in deterministic work units (DFS nodes), never time, so the
  // two grading runs agree byte-for-byte. this.nodeLimit is an absolute
  // nodesUsed cap for this puzzle; TOTAL_NODE_BUDGET caps the whole set.
  search() {
    nodesUsed++;
    this.nodes++;
    if (nodesUsed > this.nodeLimit || nodesUsed > TOTAL_NODE_BUDGET) return false;
    if (!this.propagate()) return false;
    if (this.isSolved()) return true;
    const line = this.mostConstrainedLine();
    if (!line) {
      // No line constrains anything further but cells remain unknown:
      // fall back to branching on the first unknown cell.
      let cx = -1, cy = -1;
      outer: for (let y = 0; y < this.h; y++) {
        for (let x = 0; x < this.w; x++) {
          if (this.grid[y * this.w + x] === UNKNOWN) { cx = x; cy = y; break outer; }
        }
      }
      if (cx < 0) return true;
      for (const v of [FILLED, EMPTY]) {
        const child = this.clone();
        child.set(cx, cy, v);
        child.dirtyCells([cy * this.w + cx]);
        if (child.search()) { this.grid.set(child.grid); return true; }
        if (nodesUsed > this.nodeLimit || nodesUsed > TOTAL_NODE_BUDGET) return false;
      }
      return false;
    }
    if (line.count === 0) return false;
    if (line.count <= PLACEMENT_ENUM_LIMIT) {
      // enumerate placements of that line
      let vals, clue, n;
      if (line.isRow) {
        vals = this.grid.subarray(line.index * this.w, (line.index + 1) * this.w);
        clue = this.rowClues[line.index]; n = this.w;
      } else {
        const buf = new Int8Array(this.h);
        for (let y = 0; y < this.h; y++) buf[y] = this.grid[y * this.w + line.index];
        vals = buf; clue = this.colClues[line.index]; n = this.h;
      }
      const placements = enumPlacements(vals, clue, n, []);
      // placements come out in lexicographic start order: deterministic.
      for (const st of placements) {
        const child = this.clone();
        const changed = [];
        if (line.isRow) {
          const base = line.index * this.w;
          for (let i = 0; i < n; i++) {
            const v = EMPTY;
            if (child.grid[base + i] !== v) { child.grid[base + i] = v; changed.push(base + i); }
          }
          for (let b = 0; b < clue.length; b++) {
            for (let c = st[b]; c < st[b] + clue[b]; c++) {
              if (child.grid[base + c] !== FILLED) { child.grid[base + c] = FILLED; changed.push(base + c); }
            }
          }
        } else {
          for (let i = 0; i < n; i++) {
            const c = i * this.w + line.index;
            if (child.grid[c] !== EMPTY) { child.grid[c] = EMPTY; changed.push(c); }
          }
          for (let b = 0; b < clue.length; b++) {
            for (let c = st[b]; c < st[b] + clue[b]; c++) {
              const idx = c * this.w + line.index;
              if (child.grid[idx] !== FILLED) { child.grid[idx] = FILLED; changed.push(idx); }
            }
          }
        }
        child.dirtyCells(changed);
        if (child.search()) { this.grid.set(child.grid); return true; }
        if (nodesUsed > this.nodeLimit || nodesUsed > TOTAL_NODE_BUDGET) return false;
      }
      return false;
    }
    // Too many placements: branch on one unknown cell of that line.
    let cx = -1, cy = -1;
    if (line.isRow) {
      for (let x = 0; x < this.w; x++) {
        if (this.grid[line.index * this.w + x] === UNKNOWN) { cx = x; cy = line.index; break; }
      }
    } else {
      for (let y = 0; y < this.h; y++) {
        if (this.grid[y * this.w + line.index] === UNKNOWN) { cx = line.index; cy = y; break; }
      }
    }
    if (cx < 0) return false;
    for (const v of [FILLED, EMPTY]) {
      const child = this.clone();
      child.set(cx, cy, v);
      child.dirtyCells([cy * this.w + cx]);
      if (child.search()) { this.grid.set(child.grid); return true; }
      if (nodesUsed > this.nodeLimit || nodesUsed > TOTAL_NODE_BUDGET) return false;
    }
    return false;
  }

  solve() {
    if (process.env.MAKEFUN_DIAG_PROP_ONLY) {
      this.dirtyAll();
      const ok = this.propagate();
      let unknown = 0;
      for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) unknown++;
      console.error(`[diag] propagate ok=${ok} unknown=${unknown}/${this.grid.length}`);
      return ok && unknown === 0;
    }
    this.dirtyAll();
    this.nodeLimit = nodesUsed + perPuzzleBudget(this.w, this.h);
    if (!this.probe()) return false;
    if (this.isSolved()) return true;
    const solved = this.search();
    return solved;
  }

  toText() {
    const out = [];
    for (let y = 0; y < this.h; y++) {
      let s = '';
      for (let x = 0; x < this.w; x++) {
        const v = this.grid[y * this.w + x];
        s += v === FILLED ? '#' : '.';
      }
      out.push(s);
    }
    return out.join('\n') + '\n';
  }
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  for (const id of ids) {
    const t0 = Date.now();
    const nodesBefore = nodesUsed;
    const text = readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8');
    const { w, h, rows, cols } = parsePuzzle(text);
    const puzzle = new Puzzle(w, h, rows, cols);
    const solved = puzzle.solve();
    if (process.env.MAKEFUN_DEBUG) {
      console.error(`[debug] ${id} ${w}x${h} solved=${solved} nodes=${nodesUsed - nodesBefore} ms=${Date.now() - t0} totalNodes=${nodesUsed}`);
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), puzzle.toText());
  }
}

main();
