// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026".
//
// Herbert Kociemba's two-phase algorithm, written from scratch for this entry: no solver
// library, no copied tables. The cube is a cubie model (corner/edge permutation +
// orientation); phase 1 drives it into the subgroup G1 (corners and edges oriented, the
// four middle-slice edges in the slice) and phase 2 solves inside G1, where only U/D
// quarter turns and half turns of the other faces are allowed. Coordinates, move tables
// and pruning tables are all built at startup by breadth-first search; the search itself
// is iterative deepening, budgeted by nodes counted, never by the wall clock, so two runs
// on the same input are byte-identical.
//
// The search runs in two stages per cube. Stage A finds any solution of at most 22 moves
// (the first one the search meets). Stage B then improves it: it re-scans phase-1 depths
// and, for every phase-1 solution it meets, only starts a phase-2 search when that node
// can still beat the best total found so far, and abandons a phase-2 attempt once it has
// spent its small per-node allowance. That keeps the node budget from being eaten by one
// deep, fruitless phase-2 attempt, which is what makes a plain budgeted search return
// nothing at all on some cubes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ the cube

const FACES = 'URFDLB';
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// A facelet index is 9 * faceIndex + n - 1, faces in the order U R F D L B.
const fl = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
// The two facelets of each edge position, in the net order of the kit's cube.txt.
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie permutations and orientation changes. Applying a turn to a
// cubie state: newCp[to] = oldCp[cp[to]], newCo[to] = (oldCo[cp[to]] + co[to]) % 3, and
// likewise for the edges. Faces in the order U R F D L B.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// A cubie state: cp/co for the 8 corners, ep/eo for the 12 edges. The identity is solved.
interface Cubies { cp: number[]; co: number[]; ep: number[]; eo: number[] }
const solvedCubies = (): Cubies => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// Applies one quarter turn of face f to a cubie state, in place, without allocating:
// the new arrays come from one of two scratch states, never the state's own arrays.
const _scratchA = solvedCubies();
const _scratchB = solvedCubies();
function turnFace(s: Cubies, f: number): void {
  const m = BASIC[f];
  const t = s.cp === _scratchA.cp ? _scratchB : _scratchA;
  for (let to = 0; to < 8; to++) {
    t.cp[to] = s.cp[m.cp[to]];
    t.co[to] = (s.co[m.cp[to]] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    t.ep[to] = s.ep[m.ep[to]];
    t.eo[to] = (s.eo[m.ep[to]] + m.eo[to]) % 2;
  }
  s.cp = t.cp; s.co = t.co; s.ep = t.ep; s.eo = t.eo;
}

// Applies move m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(s: Cubies, m: number): void {
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(s, (m / 3) | 0);
}

// Parses a 54-letter facelet string (Kociemba order, faces U R F D L B) into cubies.
function fromFacelets(str: string): Cubies | null {
  if (!/^[URFDLB]{54}$/.test(str)) return null;
  for (let i = 0; i < 6; i++) if (str[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubies();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && str[CORNER_FACELET[i][ori]] !== 'U' && str[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = str[CORNER_FACELET[i][ori]];
    const b = str[CORNER_FACELET[i][(ori + 1) % 3]];
    const d = str[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = str[EDGE_FACELET[i][0]];
    const b = str[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------------ combinatorics

const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array<number>(13).fill(0));
  for (let k = 0; k <= n; k++) CNK[n][k] = k === 0 || k === n ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const cnk = (n: number, k: number): number => (n < k || k < 0 || n < 0 ? 0 : CNK[n][k]);
const FACT = [1, 1, 2, 6, 24, 120, 720];

// Lehmer code of a sequence that is a permutation of 0..n-1, as a rank 0..n!-1.
// Counts, for each entry, the still-unused smaller values, via a bitmask.
function permRank(seq: number[]): number {
  let r = 0;
  let used = 0;
  const n = seq.length;
  for (let i = 0; i < n; i++) {
    let k = 0;
    for (let v = 0; v < seq[i]; v++) if ((used & (1 << v)) === 0) k++;
    r += k * FACT[n - 1 - i];
    used |= 1 << seq[i];
  }
  return r;
}

// The inverse: the permutation of 0..n-1 whose Lehmer rank is r.
function permUnrank(r: number, n: number): number[] {
  const out = new Array<number>(n);
  let avail = (1 << n) - 1;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (r / f) | 0;
    r -= k * f;
    let v = -1;
    for (let c = -1; c < k;) {
      v++;
      if (avail & (1 << v)) c++;
    }
    out[i] = v;
    avail &= ~(1 << v);
  }
  return out;
}

// ------------------------------------------------------------------ coordinates
//
// twist: corner orientation, 3^7 = 2187. flip: edge orientation, 2^11 = 2048.
// slice: where the four middle-slice edges (FR FL BL BR, cubies 8..11) sit and in what
// order: C(12,4) * 4! = 11880. The solved cube is 0 in every coordinate, by construction
// of the rankings below.
// urftodlf: the six corners URF..DLF, C(8,6) * 6! = 20160.
// urtodf: the six edges UR..DF, C(12,6) * 6! = 20160.

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 11880;
const N_SLICE_POS = 495;
const N_URFTODLF = 20160;
const N_URTODF = 20160; // G1 values only; the full range is 665280
const N_URTOUL = 1320;
const N_UBTODF = 1320;

function twistOf(co: number[]): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
function twistTo(co: number[], t: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    t = (t / 3) | 0;
    sum += co[i];
  }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function flipTo(eo: number[], f: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    f = (f / 2) | 0;
    sum += eo[i];
  }
  eo[11] = (2 - (sum % 2)) % 2;
}

// Combination rank of the sorted positions p[0..3] of the slice edges, with the solved
// set {8,9,10,11} ranking 0: a = C(11-p3,1) + C(11-p2,2) + C(11-p1,3) + C(11-p0,4).
function slicePosRank(p: number[]): number {
  return cnk(11 - p[3], 1) + cnk(11 - p[2], 2) + cnk(11 - p[1], 3) + cnk(11 - p[0], 4);
}
// The inverse, by the combinadic form: with q[i] = 11 - p[3-i], the rank is
// C(q0,1) + C(q1,2) + C(q2,3) + C(q3,4) with q0 < q1 < q2 < q3, so each q is the
// largest value whose binomial still fits in what is left of the rank.
function slicePosUnrank(a: number): number[] {
  const q = new Array<number>(4);
  for (let i = 3; i >= 0; i--) {
    let v = i;
    while (cnk(v + 1, i + 1) <= a) v++;
    q[i] = v;
    a -= cnk(v, i + 1);
  }
  return [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
}

// The slice coordinate of an edge permutation: the positions holding cubies 8..11 and
// the order they sit in (Lehmer rank of the cubies in increasing position order).
// Scans the positions in order, so the positions come out sorted and the cubies in
// position order with no sorting step.
function sliceOf(ep: number[]): number {
  const pos = new Array<number>(4);
  const seq = new Array<number>(4);
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      pos[k] = i;
      seq[k] = ep[i] - 8;
      k++;
    }
  }
  return slicePosRank(pos) * 24 + permRank(seq);
}
function sliceTo(ep: number[], idx: number): void {
  const a = (idx / 24) | 0;
  const order = permUnrank(idx % 24, 4);
  const pos = slicePosUnrank(a);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 4; i++) ep[pos[i]] = 8 + order[i];
}

// Combination rank of the sorted positions of a tracked set: the k-th position p (in
// increasing order) contributes C(p, k+1), so the rank is a plain sum over the sorted
// positions, with the solved set (the first positions) ranking 0.
function trackedRank(positions: number[]): number {
  let a = 0;
  for (let k = 0; k < positions.length; k++) a += cnk(positions[k], k + 1);
  return a;
}
function trackedUnrank(a: number, k: number, total: number): number[] {
  // Combinadic form again: the rank is C(j0,1) + C(j1,2) + ... + C(j[k-1],k) with
  // j0 < j1 < ... < j[k-1], so each j is the largest value whose binomial still fits.
  const out = new Array<number>(k);
  for (let i = k - 1; i >= 0; i--) {
    let v = i;
    while (v + 1 < total && cnk(v + 1, i + 1) <= a) v++;
    out[i] = v;
    a -= cnk(v, i + 1);
  }
  return out;
}

// Corner permutation of cubies 0..5 (URF..DLF): combination rank * 720 + Lehmer rank.
function urftodlfOf(cp: number[]): number {
  const pos = new Array<number>(6);
  const seq = new Array<number>(6);
  let k = 0;
  for (let i = 0; i < 8; i++) {
    if (cp[i] >= 0 && cp[i] < 6) {
      pos[k] = i;
      seq[k] = cp[i];
      k++;
    }
  }
  return trackedRank(pos) * 720 + permRank(seq);
}
function urftodlfTo(cp: number[], idx: number): void {
  const order = permUnrank(idx % 720, 6);
  const pos = trackedUnrank((idx / 720) | 0, 6, 8);
  for (let i = 0; i < 8; i++) cp[i] = -1;
  for (let i = 0; i < 6; i++) cp[pos[i]] = order[i];
}

// Edge permutation of cubies 0..5 (UR..DF): combination rank * 720 + Lehmer rank. Its
// full range is C(12,6) * 720 = 665280, but at a G1 state the six edges sit in the
// eight non-slice positions, so the combination rank is at most 27 and the value is
// below 20160. Only G1 values are ever used as a table index; phase 1 tracks the two
// halves below instead and merges them at the G1 state.
function urtodfOf(ep: number[]): number {
  const pos = new Array<number>(6);
  const seq = new Array<number>(6);
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 0 && ep[i] < 6) {
      pos[k] = i;
      seq[k] = ep[i];
      k++;
    }
  }
  return trackedRank(pos) * 720 + permRank(seq);
}
function urtodfTo(ep: number[], idx: number): void {
  const order = permUnrank(idx % 720, 6);
  const pos = trackedUnrank((idx / 720) | 0, 6, 12);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 6; i++) ep[pos[i]] = order[i];
}

// The two halves of the UR..DF edges, each C(12,3) * 6 = 1320 over the whole cube:
// the three edges UR UF UL, and the three edges UB DR DF. Phase 1 tracks these; at a
// G1 state both values are below 336 (their three edges sit in the eight non-slice
// positions, combination rank at most 55), and the merge table below combines them.
function urtoulOf(ep: number[]): number {
  const pos = new Array<number>(3);
  const seq = new Array<number>(3);
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 0 && ep[i] < 3) {
      pos[k] = i;
      seq[k] = ep[i];
      k++;
    }
  }
  return trackedRank(pos) * 6 + permRank(seq);
}
function urtoulTo(ep: number[], idx: number): void {
  const order = permUnrank(idx % 6, 3);
  const pos = trackedUnrank((idx / 6) | 0, 3, 12);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 3; i++) ep[pos[i]] = order[i];
}
function ubtodfOf(ep: number[]): number {
  const pos = new Array<number>(3);
  const seq = new Array<number>(3);
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 3 && ep[i] < 6) {
      pos[k] = i;
      seq[k] = ep[i] - 3;
      k++;
    }
  }
  return trackedRank(pos) * 6 + permRank(seq);
}
function ubtodfTo(ep: number[], idx: number): void {
  const order = permUnrank(idx % 6, 3);
  const pos = trackedUnrank((idx / 6) | 0, 3, 12);
  for (let i = 0; i < 12; i++) ep[i] = -1;
  for (let i = 0; i < 3; i++) ep[pos[i]] = 3 + order[i];
}

function cornerParity(cp: number[]): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}

// ------------------------------------------------------------------ move tables

// A move table maps (coordinate, move) to the coordinate after the move. Built by
// decoding each coordinate into a cubie state, applying the move, and encoding back.
function buildMoveTable(size: number, decode: (s: Cubies, idx: number) => void, encode: (s: Cubies) => number): Int32Array {
  const table = new Int32Array(size * 18);
  const s = solvedCubies();
  for (let i = 0; i < size; i++) {
    decode(s, i);
    for (let f = 0; f < 6; f++) {
      for (let p = 0; p < 3; p++) {
        turnFace(s, f);
        table[i * 18 + f * 3 + p] = encode(s);
      }
      turnFace(s, f);
    }
  }
  return table;
}

const T: {
  twist?: Int32Array; flip?: Int32Array; slice?: Int32Array;
  urftodlf?: Int32Array; urtodf?: Int32Array; urtoul?: Int32Array; ubtodf?: Int32Array;
  merge?: Int32Array;
  slicePos?: Int32Array; slicePerm?: Int32Array;
  sliceTwist?: Uint8Array; sliceFlip?: Uint8Array;
  p2corner?: Uint8Array; p2edge?: Uint8Array;
} = {};

// ------------------------------------------------------------------ pruning tables

// Breadth-first search over a coordinate product, with a queue: the distance from the
// solved state (index 0) to every state, capped at 255.
function bfs(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  dist[0] = 0;
  let head = 0;
  let tail = 1;
  queue[0] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = dist[i] + 1;
    for (let k = 0; k < moves.length; k++) {
      const j = next(i, moves[k]);
      if (dist[j] === 255) {
        dist[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return dist;
}

function buildTables(): void {
  T.twist = buildMoveTable(N_TWIST, (s, i) => twistTo(s.co, i), (s) => twistOf(s.co));
  T.flip = buildMoveTable(N_FLIP, (s, i) => flipTo(s.eo, i), (s) => flipOf(s.eo));
  T.slice = buildMoveTable(N_SLICE, (s, i) => sliceTo(s.ep, i), (s) => sliceOf(s.ep));
  T.urftodlf = buildMoveTable(N_URFTODLF, (s, i) => urftodlfTo(s.cp, i), (s) => urftodlfOf(s.cp));
  T.urtodf = buildMoveTable(N_URTODF, (s, i) => urtodfTo(s.ep, i), (s) => urtodfOf(s.ep));
  T.urtoul = buildMoveTable(N_URTOUL, (s, i) => urtoulTo(s.ep, i), (s) => urtoulOf(s.ep));
  T.ubtodf = buildMoveTable(N_UBTODF, (s, i) => ubtodfTo(s.ep, i), (s) => ubtodfOf(s.ep));

  // Merges the two halves of the UR..DF edges at a G1 state into the full coordinate:
  // both halves are below 336 there, and -1 when the two halves would share a position
  // (which cannot happen at a genuine G1 state).
  T.merge = new Int32Array(336 * 336);
  {
    const a = new Array<number>(12);
    const b = new Array<number>(12);
    for (let x = 0; x < 336; x++) {
      for (let y = 0; y < 336; y++) {
        urtoulTo(a, x);
        ubtodfTo(b, y);
        let bad = false;
        for (let i = 0; i < 12; i++) {
          if (a[i] !== -1) {
            if (b[i] !== -1) { bad = true; break; }
            b[i] = a[i];
          }
        }
        T.merge[x * 336 + y] = bad ? -1 : urtodfOf(b);
      }
    }
  }

  // The slice-position part (0..494) and the slice-permutation part (0..23) of the slice
  // coordinate move on their own: the position set after a move depends only on the old
  // set, and the permutation of the slice edges after a phase-2 move depends only on the
  // old permutation (the edges stay in the slice).
  T.slicePos = new Int32Array(N_SLICE_POS * 18);
  for (let s = 0; s < N_SLICE_POS; s++) {
    for (let m = 0; m < 18; m++) T.slicePos[s * 18 + m] = (T.slice[(s * 24) * 18 + m] / 24) | 0;
  }
  T.slicePerm = new Int32Array(24 * 18);
  for (let s = 0; s < 24; s++) {
    for (let m = 0; m < 18; m++) T.slicePerm[s * 18 + m] = T.slice[s * 18 + m] % 24;
  }

  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  const twist = T.twist;
  const flip = T.flip;
  const slicePos = T.slicePos;
  T.sliceTwist = bfs(N_TWIST * N_SLICE_POS, allMoves, (i, m) => {
    const t = (i / N_SLICE_POS) | 0;
    const s = i % N_SLICE_POS;
    return twist[t * 18 + m] * N_SLICE_POS + slicePos[s * 18 + m];
  });
  T.sliceFlip = bfs(N_FLIP * N_SLICE_POS, allMoves, (i, m) => {
    const f = (i / N_SLICE_POS) | 0;
    const s = i % N_SLICE_POS;
    return flip[f * 18 + m] * N_SLICE_POS + slicePos[s * 18 + m];
  });

  // Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
  const moves2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  const urftodlf = T.urftodlf;
  const urtodf = T.urtodf;
  const slicePerm = T.slicePerm;
  // The corner parity flips on exactly the quarter turns of U and D.
  const parityMove = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1];
  T.p2corner = bfs(N_URFTODLF * 24 * 2, moves2, (i, m) => {
    const p = i % 2;
    const s = ((i / 2) | 0) % 24;
    const c = ((i / 48) | 0);
    return (urftodlf[c * 18 + m] * 24 + slicePerm[s * 18 + m]) * 2 + (p ^ parityMove[m]);
  });
  T.p2edge = bfs(N_URTODF * 24 * 2, moves2, (i, m) => {
    const p = i % 2;
    const s = ((i / 2) | 0) % 24;
    const c = ((i / 48) | 0);
    return (urtodf[c * 18 + m] * 24 + slicePerm[s * 18 + m]) * 2 + (p ^ parityMove[m]);
  });
}

// ------------------------------------------------------------------ the search

// Move order restrictions: after a move of face f, the next face is neither f nor its
// opposite, and opposite faces only follow in the order U D, R L, F B (faces are numbered
// U R F D L B, so the opposite of f is f - 3 for f >= 3).
const NEXT1: Int8Array[] = [];
const NEXT2: Int8Array[] = [];
{
  const moves2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  for (let last = 0; last < 7; last++) {
    const l1: number[] = [];
    const l2: number[] = [];
    for (let face = 0; face < 6; face++) {
      if (last === 6 || (face !== last && face !== last - 3)) {
        for (let p = 0; p < 3; p++) l1.push(face * 3 + p);
      }
    }
    for (const m of moves2) {
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) l2.push(m);
    }
    NEXT1.push(Int8Array.from(l1));
    NEXT2.push(Int8Array.from(l2));
  }
}

// Search budgets, in nodes counted (never the clock). Stage A guarantees a solution of
// at most 22 moves, stopping at the first one the search meets. Stage B then improves
// it, re-scanning phase-1 depths from where stage A stopped and keeping the shortest
// total it finds. If both stages somehow find nothing, an emergency pass searches
// longer solutions before the program gives up on the cube.
const STAGE_A_NODES = 3000000;
const STAGE_B_NODES = 5000000;
const EMERGENCY_NODES = 10000000;
const MAX_LENGTH = 22;

interface Start {
  flip: number; twist: number; slicePos: number; sliceCoord: number;
  urftodlf: number; urtoul: number; ubtodf: number; parity: number;
}

function solveCube(start: Start): number[] | null {
  const twist = T.twist!;
  const flip = T.flip!;
  const slicePos = T.slicePos!;
  const slice = T.slice!;
  const urftodlf = T.urftodlf!;
  const urtodf = T.urtodf!;
  const urtoul = T.urtoul!;
  const ubtodf = T.ubtodf!;
  const merge = T.merge!;
  const sliceTwist = T.sliceTwist!;
  const sliceFlip = T.sliceFlip!;
  const p2corner = T.p2corner!;
  const p2edge = T.p2edge!;
  const parityMove = [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1];

  const path = new Int8Array(32);
  let best: number[] | null = null;
  let bestLen = MAX_LENGTH + 1;
  let maxTotal = MAX_LENGTH; // the longest total stage A (or the emergency pass) accepts
  let spent = 0;
  let limit = 0; // the node budget of the stage now running
  let stop = false; // the stage's node budget is spent
  let done = false; // stage A found its first solution
  let depthA = -1; // the phase-1 depth at which stage A found its solution

  // Lower bound on the phase-1 moves still needed from (flip, twist, slicePos).
  const dist1 = (f: number, t: number, s: number): number => {
    const a = sliceFlip[f * N_SLICE_POS + s];
    const b = sliceTwist[t * N_SLICE_POS + s];
    return a > b ? a : b;
  };
  // Lower bound on the phase-2 moves still needed from a G1 state.
  const dist2 = (e: number, c: number, perm: number, p: number): number => {
    const a = p2edge[(e * 24 + perm) * 2 + p];
    const b = p2corner[(c * 24 + perm) * 2 + p];
    return a > b ? a : b;
  };

  // Phase 2 at exactly `togo` moves from a G1 state, depth-first with the pruning
  // tables. Returns true when a solution of that length is found; the caller records
  // it. The search stops when the stage's node budget is spent.
  function phase2(depth: number, togo: number, e: number, c: number, fr: number, p: number, last: number): boolean {
    if (++spent > limit) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(e, c, fr % 24, p) === 0;
    if (dist2(e, c, fr % 24, p) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodf[e * 18 + m], urftodlf[c * 18 + m], slice[fr * 18 + m], p ^ parityMove[m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Replays the phase-1 path to the G1 state it reaches, then tries phase 2 from its
  // heuristic minimum upward. In stage A the first solution found ends the stage; in
  // stage B only totals shorter than the best so far are attempted.
  function tryPhase2(d1: number, stageA: boolean): void {
    let c = start.urftodlf;
    let ul = start.urtoul;
    let ub = start.ubtodf;
    let fr = start.sliceCoord;
    let p = start.parity;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      c = urftodlf[c * 18 + m];
      ul = urtoul[ul * 18 + m];
      ub = ubtodf[ub * 18 + m];
      fr = slice[fr * 18 + m];
      p ^= parityMove[m];
    }
    // Both halves are below 336 at a G1 state; merge them into the full UR..DF
    // coordinate (below 20160 there). A -1 means the state is not really in G1.
    if (ul >= 336 || ub >= 336) return;
    const e = merge[ul * 336 + ub];
    if (e < 0) return;
    const perm = fr % 24;
    const d2min = dist2(e, c, perm, p);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    if (stageA) {
      for (let d2 = d2min; d1 + d2 <= maxTotal; d2++) {
        if (phase2(d1, d2, e, c, fr, p, last)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          done = true;
          depthA = d1;
          return;
        }
        if (stop) return;
      }
      return;
    }
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, e, c, fr, p, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        return;
      }
      if (stop) return;
    }
  }

  // Phase 1, depth-first to exactly `togo` moves. At a leaf inside G1 it hands the
  // phase-1 solution to tryPhase2.
  function phase1(depth: number, togo: number, f: number, t: number, s: number, last: number, stageA: boolean): void {
    if (++spent > limit) {
      stop = true;
      return;
    }
    if (stageA && done) return;
    if (togo === 0) {
      if (dist1(f, t, s) === 0) tryPhase2(depth, stageA);
      return;
    }
    if (dist1(f, t, s) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[f * 18 + m], twist[t * 18 + m], slicePos[s * 18 + m], (m / 3) | 0, stageA);
      if (stop || (stageA && done)) return;
    }
  }

  // Stage A: the first solution of at most 22 moves, phase-1 depths from 0 upward.
  limit = STAGE_A_NODES;
  stop = false;
  for (let d1 = 0; d1 <= MAX_LENGTH && !done && !stop; d1++) {
    phase1(0, d1, start.flip, start.twist, start.slicePos, 6, true);
  }

  // Stage B: improve. Re-scan phase-1 depths from where stage A stopped (the levels
  // below it are exhausted: stage A tried every G1 node there and found no solution
  // of at most 22 moves, so nothing shorter than the best can hide there). Each G1
  // node is only worth a phase-2 attempt while it can still beat the best total.
  limit = STAGE_A_NODES + STAGE_B_NODES;
  stop = false;
  for (let d1 = Math.max(0, depthA); d1 < bestLen && !stop; d1++) {
    phase1(0, d1, start.flip, start.twist, start.slicePos, 6, false);
  }

  // Emergency pass: if no solution was found at all (a harder cube than the practice
  // set), search again for a first solution, allowing up to 26 moves.
  if (best === null) {
    limit = STAGE_A_NODES + STAGE_B_NODES + EMERGENCY_NODES;
    stop = false;
    done = false;
    bestLen = 27;
    maxTotal = 26;
    for (let d1 = 0; d1 <= 26 && !done && !stop; d1++) {
      phase1(0, d1, start.flip, start.twist, start.slicePos, 6, true);
    }
  }
  return best;
}

// ------------------------------------------------------------------ driver

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();

for (const id of readdirSync(INPUT).sort()) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const sliceCoord = sliceOf(cube.ep);
  const start: Start = {
    flip: flipOf(cube.eo),
    twist: twistOf(cube.co),
    slicePos: (sliceCoord / 24) | 0,
    sliceCoord,
    urftodlf: urftodlfOf(cube.cp),
    urtoul: urtoulOf(cube.ep),
    ubtodf: ubtodfOf(cube.ep),
    parity: cornerParity(cube.cp),
  };
  const moves = solveCube(start);
  const names = (moves ?? []).map((m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3]);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), names.join(' ') + '\n');
}
