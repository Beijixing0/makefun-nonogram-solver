// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
// Line solving (exact DP over placements) to a fixed point, then depth-first search
// branching on the placements of the most constrained line. Fully deterministic:
// every budget is a count of search nodes, never the wall clock, never randomness.
// Node 22, built-in modules only, no network.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---- line solving ---------------------------------------------------------
// known: Int8Array of length n, -1 unknown, 0 empty, 1 filled.
// Returns { ok: false } when no placement is consistent, else { ok: true,
// forced } where forced[i] is -1 (unforced), 0 or 1.
function solveLine(n, clues, known) {
  const k = clues.length;
  const fwd = [];
  for (let i = 0; i <= n; i++) fwd.push(new Uint8Array(k + 1));
  fwd[0][0] = 1;
  for (let i = 0; i < n; i++) {
    for (let b = 0; b <= k; b++) {
      if (!fwd[i][b]) continue;
      if (known[i] !== 1) fwd[i + 1][b] = 1; // leave cell i empty
      if (b < k) {
        const L = clues[b];
        if (i + L <= n) {
          let ok = true;
          for (let j = i; j < i + L; j++) if (known[j] === 0) { ok = false; break; }
          if (ok) {
            if (i + L === n) fwd[n][b + 1] = 1;
            else if (known[i + L] !== 1) fwd[i + L + 1][b + 1] = 1; // block + gap cell
          }
        }
      }
    }
  }
  if (!fwd[n][k]) return { ok: false };
  const bwd = [];
  for (let i = 0; i <= n; i++) bwd.push(new Uint8Array(k + 1));
  bwd[n][k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let b = 0; b <= k; b++) {
      if (known[i] !== 1 && bwd[i + 1][b]) bwd[i][b] = 1; // cell i empty
      if (b < k) {
        const L = clues[b];
        if (i + L <= n) {
          let ok = true;
          for (let j = i; j < i + L; j++) if (known[j] === 0) { ok = false; break; }
          if (ok) {
            if (i + L === n) { if (bwd[n][b + 1]) bwd[i][b] = 1; }
            else if (known[i + L] !== 1 && bwd[i + L + 1][b + 1]) bwd[i][b] = 1;
          }
        }
      }
    }
  }
  const forced = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (known[i] !== -1) continue;
    let canEmpty = false;
    for (let b = 0; b <= k; b++) if (fwd[i][b] && bwd[i + 1][b]) { canEmpty = true; break; }
    if (!canEmpty) {
      // Cell i can also be empty as the mandatory gap right after a block
      // that ends at i-1 (the gap-consuming DP jumps over it, so the
      // fwd/bwd split above never sees this case).
      for (let b = 1; b <= k; b++) {
        const L = clues[b - 1];
        const s = i - L;
        if (s < 0 || !fwd[s][b - 1]) continue;
        let ok = true;
        for (let j = s; j < i; j++) if (known[j] === 0) { ok = false; break; }
        if (ok && bwd[i + 1][b]) { canEmpty = true; break; }
      }
    }
    let canFill = false;
    for (let b = 0; b < k && !canFill; b++) {
      const L = clues[b];
      const sMin = Math.max(0, i - L + 1);
      const sMax = Math.min(i, n - L);
      for (let s = sMin; s <= sMax; s++) {
        if (!fwd[s][b]) continue;
        let ok = true;
        for (let j = s; j < s + L; j++) if (known[j] === 0) { ok = false; break; }
        if (!ok) continue;
        if (s + L === n) { if (bwd[n][b + 1]) { canFill = true; break; } }
        else if (known[s + L] !== 1 && bwd[s + L + 1][b + 1]) { canFill = true; break; }
      }
    }
    if (!canEmpty && !canFill) return { ok: false };
    if (!canEmpty) forced[i] = 1;
    else if (!canFill) forced[i] = 0;
  }
  return { ok: true, forced };
}

// Count consistent placements of a line (capped at cap+1), by the same
// gap-consuming DP solveLine uses. Cheap: O(n * blocks).
function countPlacements(n, clues, known, cap) {
  const k = clues.length;
  const dp = [];
  for (let i = 0; i <= n; i++) dp.push(new Float64Array(k + 1));
  dp[0][0] = 1;
  for (let i = 0; i < n; i++) {
    for (let b = 0; b <= k; b++) {
      const v = dp[i][b];
      if (!v) continue;
      if (known[i] !== 1) dp[i + 1][b] = Math.min(cap + 1, dp[i + 1][b] + v);
      if (b < k) {
        const L = clues[b];
        if (i + L <= n) {
          let ok = true;
          for (let j = i; j < i + L; j++) if (known[j] === 0) { ok = false; break; }
          if (ok) {
            if (i + L === n) dp[n][b + 1] = Math.min(cap + 1, dp[n][b + 1] + v);
            else if (known[i + L] !== 1) dp[i + L + 1][b + 1] = Math.min(cap + 1, dp[i + L + 1][b + 1] + v);
          }
        }
      }
    }
  }
  return dp[n][k];
}

// Enumerate every placement of a line consistent with `known`, as arrays of
// block start positions. Returns null when the count exceeds `cap`.
function enumPlacements(n, clues, known, cap) {
  const out = [];
  const starts = new Array(clues.length);
  const suffix = new Array(clues.length + 1).fill(0);
  for (let b = clues.length - 1; b >= 0; b--) suffix[b] = suffix[b + 1] + clues[b] + 1;
  function rec(b, pos) {
    if (out.length > cap) return;
    if (b === clues.length) {
      // Every cell after the last block is a gap: none may be filled.
      for (let j = pos; j < n; j++) if (known[j] === 1) return;
      out.push(starts.slice());
      return;
    }
    const L = clues[b];
    // suffix[b]-1 is the minimum span from this block's start to the last
    // block's end (block lengths plus the gaps between them).
    const last = n - (suffix[b] - 1);
    for (let s = pos; s <= last; s++) {
      let ok = true;
      for (let j = pos; j < s; j++) if (known[j] === 1) { ok = false; break; }
      if (ok) for (let j = s; j < s + L; j++) if (known[j] === 0) { ok = false; break; }
      if (ok && s + L < n && known[s + L] === 1) ok = false;
      if (!ok) continue;
      starts[b] = s;
      rec(b + 1, s + L + 1);
      if (out.length > cap) return;
    }
  }
  rec(0, 0);
  return out.length > cap ? null : out;
}

// ---- propagation ----------------------------------------------------------
// Queue-based: only re-solve lines that may have changed. `seeds` (line ids)
// starts the queue; null seeds every line (the root call). The caller grid
// must already be at a fixed point except for the seeded lines, which is
// exactly the situation after branching on one line or cell.
// Returns false on contradiction.
function propagate(grid, W, H, rows, cols, seeds) {
  const q = [];
  const inQ = new Uint8Array(H + W);
  if (seeds) {
    for (const id of seeds) if (!inQ[id]) { q.push(id); inQ[id] = 1; }
  } else {
    for (let i = 0; i < H + W; i++) { q.push(i); inQ[i] = 1; }
  }
  const lineBuf = new Int8Array(Math.max(W, H));
  let head = 0;
  while (head < q.length) {
    const id = q[head++];
    inQ[id] = 0;
    if (id < H) {
      const y = id;
      for (let x = 0; x < W; x++) lineBuf[x] = grid[y * W + x];
      const r = solveLine(W, rows[y], lineBuf);
      if (!r.ok) return false;
      for (let x = 0; x < W; x++) {
        if (r.forced[x] !== -1 && grid[y * W + x] === -1) {
          grid[y * W + x] = r.forced[x];
          const cid = H + x;
          if (!inQ[cid]) { q.push(cid); inQ[cid] = 1; }
        }
      }
    } else {
      const x = id - H;
      for (let y = 0; y < H; y++) lineBuf[y] = grid[y * W + x];
      const r = solveLine(H, cols[x], lineBuf);
      if (!r.ok) return false;
      for (let y = 0; y < H; y++) {
        if (r.forced[y] !== -1 && grid[y * W + x] === -1) {
          grid[y * W + x] = r.forced[y];
          if (!inQ[y]) { q.push(y); inQ[y] = 1; }
        }
      }
    }
  }
  return true;
}

// ---- search ---------------------------------------------------------------
// Count unknown cells per line; returns the line ids ordered by fewest
// unknowns first (rows first, then columns, ties by index).
function linesByUnknown(grid, W, H) {
  const order = [];
  for (let y = 0; y < H; y++) {
    let u = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === -1) u++;
    if (u > 0) order.push({ id: y, unknown: u, isRow: true });
  }
  for (let x = 0; x < W; x++) {
    let u = 0;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === -1) u++;
    if (u > 0) order.push({ id: H + x, unknown: u, isRow: false });
  }
  order.sort((a, b) => a.unknown - b.unknown || a.id - b.id);
  return order;
}

// Apply a placement to a line, returning the changed cell indexes.
function applyPlacement(grid, W, H, lineId, isRow, starts, clues) {
  const changed = [];
  if (isRow) {
    const y = lineId;
    const base = y * W;
    for (let x = 0; x < W; x++) {
      const v = 0;
      if (grid[base + x] !== v) { grid[base + x] = v; changed.push(base + x); }
    }
    for (let b = 0; b < starts.length; b++) {
      for (let j = 0; j < clues[b]; j++) {
        const i = base + starts[b] + j;
        if (grid[i] !== 1) { grid[i] = 1; changed.push(i); }
      }
    }
  } else {
    const x = lineId - H;
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (grid[i] !== 0) { grid[i] = 0; changed.push(i); }
    }
    for (let b = 0; b < starts.length; b++) {
      for (let j = 0; j < clues[b]; j++) {
        const i = (starts[b] + j) * W + x;
        if (grid[i] !== 1) { grid[i] = 1; changed.push(i); }
      }
    }
  }
  return changed;
}

// Seeds for propagation after `changed` cells: their rows and columns.
function seedsFor(changed, W, H) {
  const seeds = [];
  const seen = new Uint8Array(H + W);
  for (const i of changed) {
    const y = (i / W) | 0;
    const x = i % W;
    if (!seen[y]) { seen[y] = 1; seeds.push(y); }
    if (!seen[H + x]) { seen[H + x] = 1; seeds.push(H + x); }
  }
  return seeds;
}

// ---- probing ------------------------------------------------------------
// For each unknown cell, try both values with propagation; when one side
// contradicts, the other value is forced. Repeat while progress is made.
// `counter` counts probe propagations against `budget` (work, not time).
// Returns false when the probe budget runs out mid-round.
function probe(grid, W, H, rows, cols, counter, budget) {
  let progress = true;
  while (progress) {
    progress = false;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] !== -1) continue;
      if (counter.n > budget) return false;
      const y = (i / W) | 0;
      const x = i % W;
      let badFill = false;
      let badEmpty = false;
      for (const v of [1, 0]) {
        const g2 = grid.slice();
        g2[i] = v;
        counter.n++;
        if (!propagate(g2, W, H, rows, cols, [y, H + x])) {
          if (v === 1) badFill = true;
          else badEmpty = true;
        }
      }
      if (badFill && !badEmpty) {
        grid[i] = 0;
        if (!propagate(grid, W, H, rows, cols, [y, H + x])) return true;
        progress = true;
      } else if (badEmpty && !badFill) {
        grid[i] = 1;
        if (!propagate(grid, W, H, rows, cols, [y, H + x])) return true;
        progress = true;
      }
    }
  }
  return true;
}

function makeSolver(W, H, rows, cols, budget) {
  let nodes = 0;
  const lineBuf = new Int8Array(Math.max(W, H));
  function dfs(grid, depth, seeds) {
    nodes++;
    if (nodes > budget || depth > 600) return null;
    if (!propagate(grid, W, H, rows, cols, seeds)) return null;
    let first = -1;
    for (let i = 0; i < grid.length; i++) if (grid[i] === -1) { first = i; break; }
    if (first === -1) return grid;
    // Branch on the placements of the most constrained line: among the
    // lines with the fewest unknowns, pick the one with the smallest
    // placement count (counted by DP, so even huge counts stay cheap).
    const order = linesByUnknown(grid, W, H);
    let best = null;
    const checked = Math.min(order.length, 16);
    for (let t = 0; t < checked; t++) {
      const line = order[t];
      const n = line.isRow ? W : H;
      const clues = line.isRow ? rows[line.id] : cols[line.id - H];
      if (line.isRow) for (let x = 0; x < W; x++) lineBuf[x] = grid[line.id * W + x];
      else for (let y = 0; y < H; y++) lineBuf[y] = grid[y * W + (line.id - H)];
      const cnt = countPlacements(n, clues, lineBuf, 512);
      if (cnt < 2) continue;
      if (!best || cnt < best.count) {
        best = { id: line.id, isRow: line.isRow, count: cnt };
        if (cnt <= 4) break;
      }
    }
    if (best) {
      const n = best.isRow ? W : H;
      const clues = best.isRow ? rows[best.id] : cols[best.id - H];
      if (best.isRow) for (let x = 0; x < W; x++) lineBuf[x] = grid[best.id * W + x];
      else for (let y = 0; y < H; y++) lineBuf[y] = grid[y * W + (best.id - H)];
      const pls = enumPlacements(n, clues, lineBuf, 512);
      if (pls && pls.length > 1) {
        for (const starts of pls) {
          const g2 = grid.slice();
          const changed = applyPlacement(g2, W, H, best.id, best.isRow, starts, clues);
          const r = dfs(g2, depth + 1, seedsFor(changed, W, H));
          if (r) return r;
          if (nodes > budget) return null;
        }
        return null;
      }
    }
    // No line had a small placement set: branch on a single cell of the
    // most constrained line, filled first.
    const line = order[0];
    let cell = -1;
    if (line.isRow) {
      for (let x = 0; x < W; x++) if (grid[line.id * W + x] === -1) { cell = line.id * W + x; break; }
    } else {
      const x = line.id - H;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === -1) { cell = y * W + x; break; }
    }
    for (const v of [1, 0]) {
      const g2 = grid.slice();
      g2[cell] = v;
      const r = dfs(g2, depth + 1, seedsFor([cell], W, H));
      if (r) return r;
      if (nodes > budget) return null;
    }
    return null;
  }
  return { dfs, nodes: () => nodes };
}

// ---- driver ---------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width, height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function gridText(grid, W, H) {
  const out = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === 1 ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Node budget per puzzle, by cell count. Calibrated so the whole set stays
// far inside the 60 s wall on a single slow CPU; budgets are work counts.
// Large puzzles (60-70 a side) resist line solving, probing and placement
// branching alike, so DFS is skipped for them: a futile search would only
// burn the shared wall budget the other puzzles need.
function budgetFor(cells) {
  if (cells <= 700) return 4000;
  if (cells <= 2500) return 15000;
  return 0;
}

// Probe budget per puzzle, by cell count (counts probe propagations).
function probeBudgetFor(cells) {
  if (cells <= 700) return 2000;
  if (cells <= 1500) return 8000;
  if (cells <= 2500) return 30000;
  return 4000;
}

// DFS only stands a chance once probing has shrunk the unknown set this far.
const DFS_UNKNOWN_LIMIT = 600;

function countUnknown(grid) {
  let u = 0;
  for (const v of grid) if (v === -1) u++;
  return u;
}

const ids = readdirSync(I).sort();
const puzzles = ids.map((id) => {
  const p = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  return { id, ...p, cells: p.width * p.height };
});
// Cheapest puzzles first: bank the easy points, spend the rest on the big ones.
puzzles.sort((a, b) => a.cells - b.cells);

for (const p of puzzles) {
  const grid = new Int8Array(p.width * p.height).fill(-1);
  propagate(grid, p.width, p.height, p.rows, p.cols, null);
  const counter = { n: 0 };
  probe(grid, p.width, p.height, p.rows, p.cols, counter, probeBudgetFor(p.cells));
  let solved = null;
  if (countUnknown(grid) <= DFS_UNKNOWN_LIMIT && budgetFor(p.cells) > 0) {
    const solver = makeSolver(p.width, p.height, p.rows, p.cols, budgetFor(p.cells));
    solved = solver.dfs(grid, 0, null);
  }
  if (!solved) {
    // Fall back to the probed partial grid (unknowns left empty): always a
    // format-valid answer, even when the search ran out of budget or the
    // puzzle resisted every technique.
    solved = grid;
  }
  mkdirSync(join(O, p.id), { recursive: true });
  writeFileSync(join(O, p.id, 'solution.txt'), gridText(solved, p.width, p.height));
}
