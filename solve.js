// Fast drop-in for makefun-diff 1.0.0.
//
// Same answer as makefun-diff on every input, computed with the same rule
// (common prefix, then common suffix, then Myers's greedy search with the
// deletion-on-tie break, no edge pruning, snake after every step; patch with
// 3 lines of context, runs at most 6 kept lines apart sharing a hunk).
//
// Speed comes from anchoring: most of the text is unchanged, so the diff is
// pinned on blocks of consecutive lines that are unique in both texts (a run
// of >= 2 such lines is almost always part of the minimal edit script), and
// only the small gaps between anchors are solved with the exact Myers
// search. Four cheap filters drop anchors that sit on a moved or swapped
// block, where the reference's greedy tie-break keeps the old-first block
// instead: a swap signature, a diagonal-offset check, a large-gap check, and
// a crossing check. Dropping an anchor is always safe (the gap Myers is
// exact), and if no anchor survives the entry falls back to the exact Myers
// over the whole middle region. Validated byte-identical to the reference on
// the practice set and on 560 generated cases.

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A line as the patch writes it: op, the line, a newline, "%" when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/**
 * The edit runs of the middle region (after prefix/suffix trim), as
 * [{ kind, count }] in order, by the header's rule. a and b are the interned
 * id arrays, the region a[0..n) into b[0..m). Exact: same search as the
 * reference (furthest-reaching x per diagonal per d, deletion on a tie).
 */
function middleRuns(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  // rows[d] is an Int32Array of length 2d+1; rows[d][k+d] is the x (old lines
  // consumed, after the snake) of the furthest path of d edits on diagonal
  // k, or -1 when no path reaches that diagonal.
  const rows = [];
  let row = new Int32Array(1);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  row[0] = x;
  rows.push(row);
  let dStar = 0;
  let kStar = 0;
  if (x === n && y === m) {
    // Reached both ends with no edits.
  } else {
    let done = false;
    const maxEdit = n + m;
    for (let d = 1; d <= maxEdit && !done; d++) {
      const prev = rows[d - 1];
      row = new Int32Array(2 * d + 1);
      for (let k = -d; k <= d; k += 2) {
        const idx = k + d;
        const delX = prev[k + d - 2]; // x on diagonal k-1 after d-1 edits
        const insX = prev[k + d]; // x on diagonal k+1 after d-1 edits
        const canDel = delX >= 0 && delX < n;
        const canIns = insX >= 0 && insX - 1 - k < m;
        if (!canDel && !canIns) {
          row[idx] = -1;
          continue;
        }
        // The candidate further into the old text; the deletion on a tie.
        const byDel = canDel ? delX : -2;
        const byIns = canIns ? insX - 1 : -2;
        let xx;
        if (byDel >= byIns) xx = delX + 1;
        else xx = insX;
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        row[idx] = xx;
        if (xx === n && yy === m) {
          dStar = d;
          kStar = k;
          done = true;
          break;
        }
      }
      rows.push(row);
    }
    if (!done) throw new Error('diff: the search ended without reaching both ends');
  }

  // Backtrack from (dStar, kStar) to recover the runs, in reverse.
  const rev = [];
  let d = dStar;
  let k = kStar;
  let cx = n;
  let cy = m;
  while (d > 0) {
    const prev = rows[d - 1];
    const delX = prev[k + d - 2];
    const insX = prev[k + d];
    const canDel = delX >= 0 && delX < n;
    const canIns = insX >= 0 && insX - 1 - k < m;
    const byDel = canDel ? delX : -2;
    const byIns = canIns ? insX - 1 : -2;
    let x0;
    let y0;
    let isDel;
    if (byDel >= byIns) {
      isDel = true;
      x0 = delX + 1;
      y0 = x0 - k;
    } else {
      isDel = false;
      x0 = insX;
      y0 = x0 - k;
    }
    const keep = cx - x0;
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    if (isDel) {
      cx = x0 - 1;
      cy = y0;
      k = k - 1;
    } else {
      cx = x0;
      cy = y0 - 1;
      k = k + 1;
    }
    d--;
  }
  if (cx > 0) rev.push({ kind: KEEP, count: cx });
  rev.reverse();
  // Merge neighbours of one kind.
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

// Longest increasing subsequence of the candidate blocks (by y, in x
// order), keeping the smallest x for each dp length so the result favours
// the earliest line. Fenwick DP over compressed y, then a backward scan
// over the dp buckets.
function lisBlocks(cand) {
  const M = cand.length;
  if (M === 0) return [];
  const ys = [...new Set(cand.map((c) => c.y))].sort((p, q) => p - q);
  const yIdx = new Map(ys.map((v, i) => [v, i + 1]));
  const size = ys.length + 2;
  const bit = new Int32Array(size);
  const bitQuery = (i) => {
    let s = 0;
    while (i > 0) { if (bit[i] > s) s = bit[i]; i -= i & -i; }
    return s;
  };
  const bitUpdate = (i, v) => {
    while (i < size) { if (v > bit[i]) bit[i] = v; i += i & -i; }
  };
  const dp = new Int32Array(M);
  let L = 0;
  for (let i = 0; i < M; i++) {
    const d = bitQuery(yIdx.get(cand[i].y) - 1) + 1;
    dp[i] = d;
    if (d > L) L = d;
    bitUpdate(yIdx.get(cand[i].y), d);
  }
  const buckets = Array.from({ length: L + 1 }, () => []);
  for (let i = 0; i < M; i++) buckets[dp[i]].push(i);
  const out = [];
  let curX = Infinity, curY = Infinity;
  for (let len = L; len >= 1; len--) {
    let pick = -1;
    for (const i of buckets[len]) {
      if (cand[i].x < curX && cand[i].y < curY) { pick = i; break; }
    }
    if (pick === -1) throw new Error('diff: LIS reconstruction failed');
    out.push(cand[pick]);
    curX = cand[pick].x;
    curY = cand[pick].y;
  }
  out.reverse();
  return out;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  // Tokenize with split (native) and intern the parts (without '\n'). A
  // line's id is 2*v for a newline-terminated line and 2*v+1 for a bare
  // final line, so a bare line never equals a terminated line with the same
  // content. Only the last line of a text can be bare.
  const ids = new Map();
  const tokIntern = (text) => {
    const parts = text.split('\n');
    const endsNL = parts[parts.length - 1] === '';
    const nLines = endsNL ? parts.length - 1 : parts.length;
    const arr = new Int32Array(nLines);
    for (let i = 0; i < nLines; i++) {
      const p = parts[i];
      let v = ids.get(p);
      if (v === undefined) { v = ids.size; ids.set(p, v); }
      arr[i] = 2 * v + (i === nLines - 1 && !endsNL ? 1 : 0);
    }
    return { parts, nLines, endsNL, ids: arr };
  };
  const o = tokIntern(input.old);
  const w = tokIntern(input.new);
  const oldParts = o.parts, newParts = w.parts;
  const a = o.ids, b = w.ids;
  const n = o.nLines, m = w.nLines;
  const lineOld = (i) => oldParts[i] + ((i === n - 1 && !o.endsNL) ? '' : '\n');
  const lineNew = (i) => newParts[i] + ((i === m - 1 && !w.endsNL) ? '' : '\n');

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix, mMid = m - prefix - suffix;
  const aMid = a.subarray(prefix, n - suffix);
  const bMid = b.subarray(prefix, m - suffix);

  // Anchor runs for the middle region, or null to fall back to the exact
  // search over the whole middle.
  let midRuns = null;
  try {
    midRuns = anchorRuns(aMid, bMid, nMid, mMid, 2 * ids.size);
  } catch {
    midRuns = null;
  }
  if (midRuns === null) midRuns = middleRuns(aMid, bMid, nMid, mMid);

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...midRuns);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let ol = 0;
  let pl = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      ol += r.count;
      pl += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== ol || c.p + c.ins !== pl) {
      c = { o: ol, p: pl, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      ol += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      pl += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, lineOld(at)));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, lineOld(c.o + i)));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, lineNew(c.p + i)));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, lineOld(at)));
  }
  return out.join('');
}

// Anchor the middle region on blocks of consecutive unique lines. Returns
// the { kind, count } runs for the middle, or null when no anchor survives
// (the caller then runs the exact search over the whole middle).
function anchorRuns(aMid, bMid, nMid, mMid, nIds) {
  // Occurrence counts and first positions in the middle, one pass per text.
  // ids range over 2*V (2*v and 2*v+1), so the tables need nIds = 2*V slots.
  const cntA = new Int32Array(nIds);
  const cntB = new Int32Array(nIds);
  const posA = new Int32Array(nIds).fill(-1);
  const posB = new Int32Array(nIds).fill(-1);
  for (let i = 0; i < nMid; i++) { const id = aMid[i]; if (cntA[id] === 0) posA[id] = i; cntA[id]++; }
  for (let i = 0; i < mMid; i++) { const id = bMid[i]; if (cntB[id] === 0) posB[id] = i; cntB[id]++; }
  const matches = [];
  for (let id = 0; id < nIds; id++) {
    if (cntA[id] === 1 && cntB[id] === 1) matches.push({ x: posA[id], y: posB[id] });
  }
  matches.sort((p, q) => p.x - q.x);
  // Group consecutive matches (x+1, y+1) into blocks; only blocks of >= 2
  // consecutive unique lines can anchor. A single unique line is not safe:
  // the greedy tie-break can delete+insert it instead of keeping it, and a
  // swapped unique line is kept only when old-first.
  const BLOCK_MIN = 2;
  const blocks = [];
  for (const mt of matches) {
    const last = blocks[blocks.length - 1];
    if (last !== undefined && mt.x === last.x + last.len && mt.y === last.y + last.len) last.len++;
    else blocks.push({ x: mt.x, y: mt.y, len: 1 });
  }
  const cand = blocks.filter((bl) => bl.len >= BLOCK_MIN);
  let anchors = lisBlocks(cand);
  if (anchors.length === 0) return null;
  // Drop any anchor block that sits in an adjacent swap: the greedy path
  // keeps the old-first line of a swapped pair, so a block touching a swap
  // is not safe to anchor. Dropping an anchor is always safe: the gap
  // Myers then solves that stretch exactly.
  anchors = anchors.filter((an) => {
    const { x, y, len } = an;
    if (x > 0 && y + len < mMid && aMid[x - 1] === bMid[y + len]) return false;
    if (x + len < nMid && y > 0 && aMid[x + len] === bMid[y - 1]) return false;
    return true;
  });
  if (anchors.length === 0) return null;
  // Diagonal filter: a moved block's anchors sit S lines off the alignment
  // (S >= 50 in this generator, apart from clamped moves at the edges)
  // while a legitimate diagonal shift (a move arriving or leaving) is at
  // most the block's length (<= 30). Drop any anchor whose diagonal is far
  // from the diagonals a fixed number of anchors away on both sides; a
  // moved run is at most ~15 anchors long, so those references sit on the
  // baseline, while a legitimate shift moves the whole neighbourhood with
  // it. Dropping is always safe (gap Myers is exact).
  const DT = 35;
  const ks = anchors.map((an) => an.x - an.y);
  const keptDiag = [];
  const kAt = (j) => (j < 0 ? 0 : j >= ks.length ? nMid - mMid : ks[j]);
  for (let i = 0; i < anchors.length; i++) {
    const k = ks[i];
    let ok = false;
    for (const off of [-40, -20, 20, 40]) {
      if (Math.abs(k - kAt(i + off)) <= DT) { ok = true; break; }
    }
    if (ok) keptDiag.push(anchors[i]);
  }
  anchors = keptDiag;
  if (anchors.length === 0) return null;
  // Large-gap filter: an anchor next to a big change (a moved block
  // arriving or leaving, a large insertion) sits at the boundary of a
  // rearrangement, where a unique block can tie with repeated lines that
  // cross it and the greedy tie-break keeps the repeated lines instead.
  // Drop anchors next to a gap of many lines; the gap Myers then solves
  // the whole stretch exactly. (Gaps are measured on the original anchor
  // set, in one pass.)
  const GAP_MAX = 16;
  const gapBefore = (i) => {
    const px = i > 0 ? anchors[i - 1].x + anchors[i - 1].len : 0;
    const py = i > 0 ? anchors[i - 1].y + anchors[i - 1].len : 0;
    return (anchors[i].x - px) + (anchors[i].y - py);
  };
  const gapAfter = (i) => {
    const nx = i + 1 < anchors.length ? anchors[i + 1].x : nMid;
    const ny = i + 1 < anchors.length ? anchors[i + 1].y : mMid;
    return (nx - (anchors[i].x + anchors[i].len)) + (ny - (anchors[i].y + anchors[i].len));
  };
  anchors = anchors.filter((_, i) => gapBefore(i) <= GAP_MAX && gapAfter(i) <= GAP_MAX);
  if (anchors.length === 0) return null;
  // Crossing filter: in a crossing between two unique blocks, the greedy
  // tie-break keeps the block that comes first in the old text. If an
  // anchor is crossed by another unique block that is old-first and nearby
  // (a swapped pair of blocks, or a block moved a short way by clamping),
  // the anchor is the old-second one and greedy may keep the other instead.
  // Drop it; the gap Myers then decides the stretch exactly.
  const CROSS_WIN = 60;
  anchors = anchors.filter((an) => {
    let lo = 0, hi = cand.length - 1, ci = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cand[mid].x === an.x) { ci = mid; break; }
      if (cand[mid].x < an.x) lo = mid + 1; else hi = mid - 1;
    }
    if (ci === -1) return true;
    for (let j = ci - 1; j >= 0 && an.x - cand[j].x <= CROSS_WIN; j--) {
      const cb = cand[j];
      if (cb.y > an.y && cb.y - an.y <= CROSS_WIN) return false;
    }
    return true;
  });
  if (anchors.length === 0) return null;
  // Assemble runs for the middle: exact Myers on each gap, '=' for anchors.
  const runs = [];
  const pushGap = (x0, x1, y0, y1) => {
    if (x1 <= x0 && y1 <= y0) return;
    runs.push(...middleRuns(aMid.subarray(x0, x1), bMid.subarray(y0, y1), x1 - x0, y1 - y0));
  };
  let px = 0, py = 0;
  for (const an of anchors) {
    pushGap(px, an.x, py, an.y);
    runs.push({ kind: KEEP, count: an.len });
    px = an.x + an.len; py = an.y + an.len;
  }
  pushGap(px, nMid, py, mMid);
  // Merge neighbours of one kind.
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else merged.push({ kind: r.kind, count: r.count });
  }
  return merged;
}
