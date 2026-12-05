// calc: exact math for the model, so it never does arithmetic in its head. A small math language parsed here, with no eval,
// so nothing the model (or a page it read) writes can run code. Whole numbers of any size, fractions and decimals are
// exact; sqrt, sin, ln and friends give 15 significant digits. Lists and matrices, statistics, number theory, and
// numeric calculus: solve, nsolve, roots, integrate, diff, limit, sum, prod.
// ponytail: calculus is numeric (a number out, not a formula); the tool description sends symbolic work to sympy via bash.
// ponytail: runs on Moltro's own thread, so a heavy problem holds the screen until it finishes or the 5 s budget runs out.

const BUDGET_MS = 5000, MAX_BITS = 200000; // a runaway problem stops after 5 s; no exact number past ~60,000 digits
let deadline = 0, steps = 0;
const undef = msg => Object.assign(new Error(msg), { undef: true }); // undefined at this one point: solve, integrate and limit skip such points
const tick = () => { if (!(++steps & 1023) && Date.now() > deadline) throw new Error("took longer than 5 seconds: try a smaller range, fewer terms or smaller numbers"); };

/* ---------- numbers: exact rationals {n, d} (BigInt, d > 0, lowest terms), floats, booleans; lists are arrays ---------- */
const absB = n => (n < 0n ? -n : n);
const gcdB = (a, b) => { a = absB(a); b = absB(b); while (b) [a, b] = [b, a % b]; return a; };
const bits = n => absB(n).toString(2).length;
const Q = (n, d = 1n) => {
  if (d === 0n) throw undef("division by zero");
  if (d < 0n) { n = -n; d = -d; }
  const g = gcdB(n, d);
  return g > 1n ? { n: n / g, d: d / g } : { n, d };
};
const ZERO = Q(0n), ONE = Q(1n);
const isQ = v => v !== null && typeof v === "object" && typeof v.n === "bigint";
const isInt = v => isQ(v) && v.d === 1n;
const nb = v => (typeof v === "boolean" ? (v ? ONE : ZERO) : v); // true and false count as 1 and 0
const qnum = ({ n, d }) => { const s = Math.max(bits(n), bits(d)) - 1000; if (s > 0) { n >>= BigInt(s); d >>= BigInt(s); } return d ? Number(n) / Number(d) : n < 0n ? -Infinity : Infinity; };
const kind = v => (Array.isArray(v) ? "a list" : typeof v === "string" ? "text" : "a number");
const F = v => { // as a float
  v = nb(v);
  if (typeof v === "number") return v;
  if (isQ(v)) return qnum(v);
  throw new Error(`expected a number, got ${kind(v)}`);
};
const intOf = (v, what = "a whole number") => {
  v = nb(v);
  if (isInt(v)) return v.n;
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  throw new Error(`expected ${what}`);
};
const floorQ = q => { const f = q.n / q.d; return q.n < 0n && f * q.d !== q.n ? f - 1n : f; }; // BigInt division truncates
function parseNum(s) { // "1.5e-3" → exactly 3/2000
  if (/^0x/i.test(s)) return Q(BigInt(s));
  if (/^0b/i.test(s)) return Q(BigInt(s));
  const [, int = "", frac = "", exp = "0"] = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(s);
  const e = Number(exp) - frac.length;
  if (Math.abs(e) > 10000) throw new Error("exponent too large");
  const m = BigInt(int + frac || "0");
  return e >= 0 ? Q(m * 10n ** BigInt(e)) : Q(m, 10n ** BigInt(-e));
}
const toQ = v => { v = nb(v); if (isQ(v)) return v; if (!Number.isFinite(v)) throw new Error("expected a finite number"); return v < 0 ? neg(parseNum(String(-v))) : parseNum(String(v)); };

/* ---------- arithmetic ---------- */
const QOPS = {
  "+": (a, b) => Q(a.n * b.d + b.n * a.d, a.d * b.d),
  "-": (a, b) => Q(a.n * b.d - b.n * a.d, a.d * b.d),
  "*": (a, b) => Q(a.n * b.n, a.d * b.d),
  "/": (a, b) => Q(a.n * b.d, a.d * b.n),
  "%": (a, b) => { if (!b.n) throw undef("division by zero"); const k = floorQ(Q(a.n * b.d, a.d * b.n)); return QOPS["-"](a, Q(b.n * k, b.d)); },
};
const FOPS = {
  "+": (x, y) => x + y, "-": (x, y) => x - y, "*": (x, y) => x * y,
  "/": (x, y) => { if (y === 0) throw undef("division by zero"); return x / y; },
  "%": (x, y) => { if (y === 0) throw undef("division by zero"); return x - y * Math.floor(x / y); }, // the sign follows the divisor
};
const isMat = v => Array.isArray(v) && v.length > 0 && v.every(r => Array.isArray(r) && r.length > 0 && r.length === v[0].length && r.every(x => !Array.isArray(x)));
const isVec = v => Array.isArray(v) && !v.some(Array.isArray);
function arith(op, a, b) {
  a = nb(a); b = nb(b);
  if (Array.isArray(a) || Array.isArray(b)) {
    if (op === "*" && isMat(a) && (isMat(b) || isVec(b))) return matmul(a, b);
    if (op === "*" && isVec(a) && isMat(b)) return matmul([a], b)[0];
    if (Array.isArray(a) && Array.isArray(b)) { if (a.length !== b.length) throw new Error(`can't combine lists of ${a.length} and ${b.length} items`); return a.map((x, i) => arith(op, x, b[i])); }
    return Array.isArray(a) ? a.map(x => arith(op, x, b)) : b.map(y => arith(op, a, y));
  }
  if (typeof a === "string" || typeof b === "string") throw new Error(`can't do math on ${JSON.stringify(typeof a === "string" ? a : b)}`);
  if (isQ(a) && isQ(b)) return QOPS[op](a, b);
  return FOPS[op](F(a), F(b));
}
const neg = v => { v = nb(v); return Array.isArray(v) ? v.map(neg) : isQ(v) ? Q(-v.n, v.d) : -F(v); };
function compare(op, a, b) {
  a = nb(a); b = nb(b);
  if (Array.isArray(a) || Array.isArray(b)) throw new Error("compare numbers, not lists");
  let s;
  if (isQ(a) && isQ(b)) s = Math.sign(Number(a.n * b.d - b.n * a.d));
  else { const x = F(a), y = F(b); s = Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x), Math.abs(y)) ? 0 : Math.sign(x - y); } // floats: equal to 12 digits
  return { "<": s < 0, ">": s > 0, "<=": s <= 0, ">=": s >= 0, "==": s === 0, "!=": s !== 0 }[op];
}
function iroot(n, k) { // ⌊n^(1/k)⌋ for n ≥ 0
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(bits(n) / Number(k)));
  for (;;) { const y = ((k - 1n) * x + n / x ** (k - 1n)) / k; if (y >= x) return x; x = y; }
}
function exactRoot(q, k) { // q^(1/k) when it comes out exact (8^(1/3) = 2, (4/9)^(1/2) = 2/3), else null
  if (k > 64n || (q.n < 0n && k % 2n === 0n)) return null;
  const a = iroot(absB(q.n), k), b = iroot(q.d, k);
  return a ** k === absB(q.n) && b ** k === q.d ? Q(q.n < 0n ? -a : a, b) : null;
}
function pow(a, b) {
  a = nb(a); b = nb(b);
  if (Array.isArray(a)) return isMat(a) && a.length === a[0].length && isInt(b) ? matpow(a, b.n) : a.map(x => pow(x, b));
  if (Array.isArray(b)) return b.map(y => pow(a, y));
  if (isQ(a) && isQ(b)) {
    if (b.d === 1n) {
      if (a.n === 0n) { if (b.n < 0n) throw undef("division by zero"); return b.n ? ZERO : ONE; }
      if (a.d === 1n && absB(a.n) === 1n) return a.n < 0n && b.n % 2n ? Q(-1n) : ONE;
      const k = absB(b.n);
      if ((bits(a.n) + bits(a.d)) * Number(k) > MAX_BITS) { // too many digits to keep exact: a float if it fits
        const f = Math.pow(qnum(a), Number(b.n));
        if (Number.isFinite(f) && f !== 0) return f;
        throw new Error(`too big to work out (about ${Math.round(Math.abs(Number(b.n) * Math.log10(Math.abs(qnum(a)))))} digits)`);
      }
      const p = Q(a.n ** k, a.d ** k);
      return b.n < 0n ? Q(p.d, p.n) : p;
    }
    const r = exactRoot(a, b.d);
    if (r) return pow(r, Q(b.n));
    if (a.n < 0n && b.d % 2n === 1n) return (b.n % 2n ? -1 : 1) * Math.pow(-qnum(a), qnum(b)); // odd roots of negatives are real
  }
  const x = F(a), y = F(b);
  if (x < 0 && !Number.isInteger(y)) throw undef("not a real number (a fractional power of a negative number)");
  return Math.pow(x, y);
}
function fact(v) {
  v = nb(v);
  if (Array.isArray(v)) return v.map(fact);
  if (isInt(v) || (typeof v === "number" && Number.isInteger(v))) {
    const n = intOf(v);
    if (n < 0n) throw new Error("factorial of a negative number");
    if (n > 12000n) throw new Error("too big to work out exactly (n! past 12000)");
    let r = 1n; for (let i = 2n; i <= n; i++) r *= i;
    return Q(r);
  }
  return gamma(F(v) + 1);
}

/* ---------- matrices (exact when every entry is) ---------- */
function matmul(A, B) {
  const vec = !isMat(B), Bm = vec ? B.map(x => [x]) : B;
  if (A[0].length !== Bm.length) throw new Error(`can't multiply a ${A.length}×${A[0].length} matrix by ${vec ? `a list of ${B.length}` : `a ${Bm.length}×${Bm[0].length} matrix`}`);
  const C = A.map(r => Bm[0].map((_, j) => r.reduce((s, x, k) => arith("+", s, arith("*", x, Bm[k][j])), ZERO)));
  return vec ? C.map(r => r[0]) : C;
}
const identity = n => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? ONE : ZERO)));
function matpow(A, e) {
  if (e < 0n) { A = inv(A); e = -e; }
  let R = identity(A.length);
  while (e > 0n) { if (e & 1n) R = matmul(R, A); A = matmul(A, A); e >>= 1n; }
  return R;
}
function gaussJordan(M, cols) { // reduced row echelon form of a copy, with the rank and (for square ones) the determinant
  M = M.map(r => r.map(nb));
  const scale = Math.max(1e-300, ...M.flat().map(x => Math.abs(F(x)))), zero = v => (isQ(v) ? v.n === 0n : Math.abs(v) <= 1e-12 * scale);
  let det = ONE, r = 0;
  for (let c = 0; c < cols && r < M.length; c++) {
    let best = r;
    for (let i = r + 1; i < M.length; i++) if (Math.abs(F(M[i][c])) > Math.abs(F(M[best][c]))) best = i;
    if (zero(M[best][c])) { det = ZERO; continue; }
    if (best !== r) { [M[r], M[best]] = [M[best], M[r]]; det = neg(det); }
    const pv = M[r][c];
    det = arith("*", det, pv);
    M[r] = M[r].map(x => arith("/", x, pv));
    for (let i = 0; i < M.length; i++) if (i !== r && !zero(M[i][c])) { const f = M[i][c]; M[i] = M[i].map((x, j) => arith("-", x, arith("*", f, M[r][j]))); }
    r++;
  }
  return { M, rank: r, det: r === cols ? det : ZERO };
}
const square = (A, name) => { if (!isMat(A) || A.length !== A[0].length) throw new Error(`${name} needs a square matrix, like [[1, 2], [3, 4]]`); return A; };
const inv = A => {
  const n = square(A, "inv").length, g = gaussJordan(A.map((r, i) => [...r, ...identity(n)[i]]), n);
  if (g.rank < n) throw new Error("this matrix has no inverse (its determinant is 0)");
  return g.M.map(r => r.slice(n));
};
function linsolve(A, b) {
  if (!isMat(A)) throw new Error("linsolve(A, b) takes a matrix of coefficients and a list of right-hand sides");
  const n = A[0].length, cols = isMat(b) ? b : b.map(x => [x]);
  if (cols.length !== A.length) throw new Error(`A has ${A.length} rows but b has ${cols.length} values`);
  const g = gaussJordan(A.map((r, i) => [...r, ...cols[i]]), n);
  if (g.M.slice(g.rank).some(r => r.slice(n).some(x => (isQ(x) ? x.n !== 0n : Math.abs(x) > 1e-9)))) throw new Error("no solution: the equations contradict each other");
  if (g.rank < n) throw new Error("no single solution: the equations don't pin down every unknown");
  const out = g.M.slice(0, n).map(r => r.slice(n));
  return isMat(b) ? out : out.map(r => r[0]);
}

/* ---------- number theory ---------- */
const SMALL_PRIMES = (() => { const s = new Uint8Array(10001), p = []; for (let i = 2; i <= 10000; i++) if (!s[i]) { p.push(BigInt(i)); for (let j = i * i; j <= 10000; j += i) s[j] = 1; } return p; })();
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { tick(); if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; };
function isPrime(n) { // Miller–Rabin: certain below 3.3e24, "probably prime" (wrong under 4^-12 of the time) above
  if (n < 2n) return false;
  for (const p of SMALL_PRIMES.slice(0, 12)) { if (n === p) return true; if (n % p === 0n) return false; }
  let d = n - 1n, s = 0;
  while (!(d & 1n)) { d >>= 1n; s++; }
  witness: for (const a of SMALL_PRIMES.slice(0, 12)) {
    let x = modpow(a, d, n);
    if (x === 1n || x === n - 1n) continue;
    for (let i = 1; i < s; i++) { x = x * x % n; if (x === n - 1n) continue witness; }
    return false;
  }
  return true;
}
function rho(n) { // Pollard's rho: a factor of a composite n
  if (n % 2n === 0n) return 2n;
  for (let c = 1n; ; c++) {
    let x = 2n, y = 2n, d = 1n;
    const f = v => (v * v + c) % n;
    while (d === 1n) { tick(); x = f(x); y = f(f(y)); d = gcdB(x - y, n); }
    if (d !== n) return d;
  }
}
function factorize(n) { // prime → power, smallest first
  const out = new Map(), add = p => out.set(p, (out.get(p) || 0) + 1);
  for (const p of SMALL_PRIMES) { if (p * p > n) break; while (n % p === 0n) { add(p); n /= p; } }
  const split = m => { if (m === 1n) return; if (isPrime(m)) return add(m); const d = rho(m); split(d); split(m / d); };
  split(n);
  return new Map([...out].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
}
const posInt = (v, name) => { const n = intOf(v, `a whole number for ${name}`); if (n < 1n) throw new Error(`${name} needs a positive whole number`); return n; };
function fib(n) { // fast doubling: [F(n), F(n+1)]
  if (n === 0n) return [0n, 1n];
  const [a, b] = fib(n >> 1n), c = a * (2n * b - a), d = a * a + b * b;
  return n & 1n ? [d, c + d] : [c, d];
}

/* ---------- special functions ---------- */
const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
function gamma(x) {
  if (Number.isInteger(x) && x <= 0) return NaN;
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x));
  x -= 1;
  let a = LANCZOS[0];
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += LANCZOS[i] / (x + i);
  return Math.sqrt(2 * Math.PI) * t ** (x + 0.5) * Math.exp(-t) * a;
}
function erfc(x) {
  if (x < 0) return 2 - erfc(-x);
  if (x < 2.5) { // the Taylor series of erf
    let term = x, sum = x;
    for (let n = 1; Math.abs(term) > 1e-17 * Math.abs(sum); n++) { term *= -x * x / n; sum += term / (2 * n + 1); }
    return 1 - 2 / Math.sqrt(Math.PI) * sum;
  }
  let f = x; // the continued fraction of erfc
  for (let k = 60; k >= 1; k--) f = x + k / 2 / f;
  return Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}
const normcdf = (x, mu = 0, s = 1) => 0.5 * erfc(-(x - mu) / (s * Math.SQRT2));
function norminv(p, mu = 0, s = 1) {
  if (!(p > 0 && p < 1)) throw new Error("norminv needs a probability between 0 and 1");
  let lo = -40, hi = 40;
  for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (normcdf(m) < p) lo = m; else hi = m; }
  return mu + s * (lo + hi) / 2;
}

/* ---------- numeric calculus ---------- */
const clean = (x, tol = 1e-12) => (Math.abs(x) < 1e-13 ? 0 : Math.abs(x - Math.round(x)) <= tol * Math.max(1, Math.abs(x)) ? Math.round(x) : x);
function bisect(g, lo, hi, ylo) {
  for (let i = 0; i < 200; i++) {
    const m = (lo + hi) / 2;
    if (m === lo || m === hi) break;
    const ym = g(m);
    if (ym === 0) return m;
    if (Math.sign(ym) === Math.sign(ylo)) { lo = m; ylo = ym; } else hi = m;
  }
  return (lo + hi) / 2;
}
function golden(f, lo, hi) { // where f is smallest in [lo, hi]
  const r = (Math.sqrt(5) - 1) / 2;
  let a = lo, b = hi, c = b - r * (b - a), d = a + r * (b - a), fc = f(c), fd = f(d);
  for (let i = 0; i < 120; i++) { if (fc < fd) { b = d; d = c; fd = fc; c = b - r * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + r * (b - a); fd = f(d); } }
  return (a + b) / 2;
}
function findRoots(g, a, b) { // every real root in [a, b]: sign changes, plus dips that just touch zero, like (x - 1)^2
  const N = 20000, h = (b - a) / N, roots = [];
  const add = (r, tol) => { r = clean(r, tol); if (!roots.some(q => Math.abs(q - r) <= 1e-9 * Math.max(1, Math.abs(r)))) roots.push(r); };
  let xp = NaN, yp = NaN, x0 = a, y0 = g(a);
  for (let i = 1; i <= N; i++) {
    const x1 = i === N ? b : a + i * h, y1 = g(x1);
    if (y0 === 0) add(x0, 1e-12);
    else if (Number.isFinite(y0) && Number.isFinite(y1) && y1 !== 0 && Math.sign(y0) !== Math.sign(y1)) {
      const r = bisect(g, x0, x1, y0);
      if (Math.abs(g(r)) <= 1e-6 * (1 + Math.abs(y0) + Math.abs(y1))) add(r, 1e-12); // not a pole like 1/x
    } else if (Math.abs(y0) < Math.abs(yp) && Math.abs(y0) < Math.abs(y1) && Math.sign(yp) === Math.sign(y0) && Math.sign(y0) === Math.sign(y1)) {
      const r = golden(t => Math.abs(g(t)), xp, x1);
      if (Math.abs(g(r)) < 1e-10 * (1 + Math.abs(yp))) add(r, 1e-7);
    }
    xp = x0; yp = y0; x0 = x1; y0 = y1;
  }
  if (y0 === 0) add(x0, 1e-12);
  return roots.sort((p, q) => p - q);
}
function secant(g, x) { // a root near x, or null
  let x0 = x, x1 = x + (Math.abs(x) * 1e-4 || 1e-4), y0 = g(x0), y1 = g(x1);
  const start = Math.abs(y0);
  for (let i = 0; i < 200 && y1 !== 0; i++) {
    const d = y1 - y0;
    if (d === 0 || !Number.isFinite(d)) break;
    const x2 = x1 - y1 * (x1 - x0) / d;
    x0 = x1; y0 = y1; x1 = x2; y1 = g(x1);
    if (Math.abs(x1 - x0) <= 1e-15 * Math.max(1, Math.abs(x1))) break;
  }
  return Number.isFinite(y1) && Math.abs(y1) <= 1e-9 * Math.max(1, start) ? clean(x1) : null;
}
function gaussF(A, b) { // float Gaussian elimination with partial pivoting, null if singular
  const n = A.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[p][c])) p = i;
    if (!(Math.abs(M[p][c]) > 1e-300)) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let i = c + 1; i < n; i++) { const f = M[i][c] / M[c][c]; for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j]; }
  }
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x;
}
// Gauss–Kronrod 7/15 nodes and weights (QUADPACK), adaptive: split the piece with the biggest error estimate
const XGK = [0.991455371120812639206854697526329, 0.949107912342758524526189684047851, 0.864864423359769072789712788640926, 0.741531185599394439863864773280788, 0.586087235467691130294144845693013, 0.405845151377397166906606412076961, 0.207784955007898467600689403773245, 0];
const WGK = [0.022935322010529224963732008058970, 0.063092092629978553290700663189204, 0.104790010322250183839876322541518, 0.140653259715525918745189590510238, 0.169004726639267902826583426598550, 0.190350578064785409913256402421014, 0.204432940075298892414161999234649, 0.209482141084727828012999174891714];
const WG = [0.129484966168869693270611432679082, 0.279705391489276667901467771423780, 0.381830050505118944950369775488975, 0.417959183673469387755102040816327];
function gk15(f, a, b) {
  const c = (a + b) / 2, h = (b - a) / 2, fc = f(c);
  let k = fc * WGK[7], g = fc * WG[3];
  for (let j = 0; j < 7; j++) { const x = h * XGK[j], s = f(c - x) + f(c + x); k += WGK[j] * s; if (j % 2) g += WG[(j - 1) / 2] * s; }
  return [a, b, k * h, Math.abs((k - g) * h)];
}
function integrate(f, a, b) {
  if (a === b) return 0;
  if (a > b) { const r = integrate(f, b, a); return typeof r === "number" ? -r : r; }
  const nudge = x => { const v = f(x); return Number.isNaN(v) ? f(x + 1e-9 * Math.max(1, Math.abs(x))) : v; }; // one bad point, like sin(x)/x at 0
  const at = (x, jac) => { const v = nudge(x); return Number.isNaN(v) && Math.abs(x) > 1e100 ? 0 : v * jac; }; // far out on an infinite range: 0 × ∞ means 0
  let g = nudge, lo = a, hi = b; // infinite ends: change variable onto a finite piece
  if (a === -Infinity && b === Infinity) { g = t => { const d = 1 - t * t; return at(t / d, (1 + t * t) / (d * d)); }; lo = -1; hi = 1; }
  else if (b === Infinity) { g = t => at(a + t / (1 - t), 1 / ((1 - t) * (1 - t))); lo = 0; hi = 1; }
  else if (a === -Infinity) { g = t => at(b - (1 - t) / t, 1 / (t * t)); lo = 0; hi = 1; }
  const parts = [gk15(g, lo, hi)];
  let total = 0, err = 0;
  for (let n = 0; n < 3000; n++) {
    total = 0; err = 0; let worst = 0;
    parts.forEach((p, i) => { total += p[2]; err += p[3]; if (p[3] > parts[worst][3]) worst = i; });
    if (Number.isNaN(total)) throw new Error("the function isn't defined everywhere in that range");
    if (!Number.isFinite(total)) throw new Error("the integral diverges");
    if (err <= Math.max(1e-14, 1e-12 * Math.abs(total))) return clean(total);
    const [l, r] = parts[worst], m = (l + r) / 2;
    if (m === l || m === r) throw new Error("the integral diverges (it never settles, however finely the range is split)");
    parts.splice(worst, 1, gk15(g, l, m), gk15(g, m, r));
  }
  return `≈ ${fmtF(total)} (only accurate to about ${err.toPrecision(2)}: the integral may diverge or the function jump)`;
}
function deriv(f, x, order = 1) { // Ridders' extrapolation of central differences
  if (order > 1) return deriv(t => deriv(f, t, order - 1), x);
  const CON = 1.4, CON2 = CON * CON, a = Array.from({ length: 10 }, () => []);
  let h = 0.1 * (Math.abs(x) || 1), best = NaN, err = Infinity;
  a[0][0] = (f(x + h) - f(x - h)) / (2 * h);
  for (let i = 1; i < 10; i++) {
    h /= CON;
    a[0][i] = (f(x + h) - f(x - h)) / (2 * h);
    let fac = CON2;
    for (let j = 1; j <= i; j++) {
      a[j][i] = (a[j - 1][i] * fac - a[j - 1][i - 1]) / (fac - 1); fac *= CON2;
      const e = Math.max(Math.abs(a[j][i] - a[j - 1][i]), Math.abs(a[j][i] - a[j - 1][i - 1]));
      if (e <= err) { err = e; best = a[j][i]; }
    }
    if (Math.abs(a[i][i] - a[i - 1][i - 1]) >= 2 * err) break;
  }
  if (!Number.isFinite(best)) throw new Error(`the function has no derivative at ${fmtF(x)} (or isn't defined around it)`);
  return best;
}
function limitOf(f, a) { // Richardson extrapolation as x closes in from each side (x = ±1/h for infinity)
  const side = dir => {
    const g = Number.isFinite(a) ? h => f(a + dir * h) : h => f(Math.sign(a) / h), h0 = Number.isFinite(a) ? 0.1 * Math.max(1, Math.abs(a)) : 0.1;
    const T = [];
    let best = NaN, err = Infinity;
    for (let i = 0; i < 14; i++) {
      T[i] = [g(h0 / 2 ** i)];
      for (let j = 1; j <= i; j++) {
        T[i][j] = T[i][j - 1] + (T[i][j - 1] - T[i - 1][j - 1]) / (2 ** j - 1);
        const e = Math.abs(T[i][j] - T[i - 1][j - 1]);
        if (e < err) { err = e; best = T[i][j]; }
      }
    }
    const raw = T.map(r => r[0]), d = raw.slice(1).map((v, i) => v - raw[i]), big = a => Math.max(...a.map(Math.abs));
    if (raw.every(Number.isNaN)) return undefined; // not defined on this side
    if (big(d.slice(-4)) <= 0.9 * big(d.slice(-8, -4)) || big(d.slice(-4)) <= 1e-13 * (1 + Math.abs(raw.at(-1)))) { // the steps shrink: it settles
      // Richardson assumes whole powers of h; Aitken catches the rest, like sqrt(h). Keep whichever agrees with itself better,
      // and only the digits it vouches for.
      const ait = i => { const den = raw[i] - 2 * raw[i - 1] + raw[i - 2]; return den ? raw[i] - (raw[i] - raw[i - 1]) ** 2 / den : raw[i]; };
      const errA = Math.max(Math.abs(ait(13) - ait(12)), Math.abs(ait(12) - ait(11)));
      const nz = d.slice(-6).filter(x => x), wavy = !(nz.every(x => x > 0) || nz.every(x => x < 0)); // like x·sin(1/x): settles, but not smoothly
      const [v, e] = wavy ? [raw[13], big(d.slice(-4))] : errA < err ? [ait(13), 100 * errA] : [best, 100 * err]; // 100×: the estimates run optimistic
      if (Math.abs(v) <= e) return 0;
      return Number(v.toPrecision(e ? Math.max(1, Math.min(15, Math.floor(Math.log10(Math.abs(v) / e)))) : 15));
    }
    const tail = d.slice(-6);
    return tail.every(v => v > 0) || tail.every(v => v < 0) ? Math.sign(tail.at(-1)) * Infinity : NaN; // heads off to ±∞, or keeps wobbling
  };
  const wobble = "no limit: the function keeps oscillating there";
  if (!Number.isFinite(a)) { const v = side(1); if (v === undefined) throw new Error("the function isn't defined out there"); return Number.isNaN(v) ? wobble : clean(v, 1e-9); }
  const L = side(-1), R = side(1);
  if (L === undefined && R === undefined) throw new Error(`the function isn't defined near ${fmtF(a)}`);
  if (L === undefined || R === undefined) { const v = L ?? R; return Number.isNaN(v) ? wobble : `${fmtF(clean(v, 1e-9))} (from the ${L === undefined ? "right" : "left"} only: the function isn't defined on the other side)`; }
  if (Number.isNaN(L) || Number.isNaN(R)) return wobble;
  if (L === R) return L;
  if (Number.isFinite(L) && Math.abs(L - R) <= 1e-6 * (1 + Math.abs(L))) return clean((L + R) / 2, 1e-9);
  return `no single limit: from the left it's ${fmtF(L)}, from the right ${fmtF(R)}`;
}
function infiniteSum(term, k0) { // terms until they stop mattering; slow ones are extrapolated from a million terms
  let S = 0, c = 0, small = 0, alternating = 0, prev = 0;
  const marks = [], partial = [];
  for (let k = k0, n = 1; n <= 2 ** 20; k++, n++) {
    const t = term(k);
    if (!Number.isFinite(t)) throw new Error(`term ${k} isn't a finite number`);
    const y = t - c, s = S + y; c = s - S - y; S = s; // Kahan summation
    if (prev && Math.sign(t) !== Math.sign(prev)) alternating++;
    prev = t;
    if (t === 0 || Math.abs(t) <= 1e-17 * Math.abs(S)) { if (++small >= 10) return S; } else small = 0;
    if (n === 2 ** 17 || n === 2 ** 18 || n === 2 ** 19 || n === 2 ** 20) marks.push(S);
    if (n > 2 ** 20 - 12) partial.push(S);
  }
  // slow: estimate the rest two ways, and show only the digits both agree on
  const approx = (v, other, how) => {
    const e = Math.abs(v - other), digits = e ? Math.max(2, Math.min(15, Math.floor(Math.log10(Math.abs(v) / e)))) : 15;
    return `≈ ${fmtF(Number(clean(v, 1e-10).toPrecision(digits)))} (good to about ${digits} digits: the series converges slowly, so this is ${how} from a million terms)`;
  };
  if (alternating > 2 ** 19) { // alternating: average neighbouring partial sums until one number is left
    const avg = p => { while (p.length > 1) p = p.slice(1).map((v, i) => (v + p[i]) / 2); return p[0]; };
    return approx(avg(partial), avg(partial.slice(1)), "averaged");
  }
  const extrapolate = (s1, s2, s3) => { const d1 = s2 - s1, d2 = s3 - s2, r = d2 / d1; return { r, v: d2 ? s3 + d2 * r / (1 - r) : s3 }; };
  const a = extrapolate(...marks.slice(1)), b = extrapolate(...marks.slice(0, 3));
  if (marks[3] === marks[2]) return S;
  if (!(a.r > 0 && a.r < 0.95)) throw new Error(`the sum doesn't converge (after a million terms it's ${fmtF(S)} and still growing)`);
  return approx(a.v, b.v, "extrapolated");
}

/* ---------- complex numbers, for polynomial roots ---------- */
const C = (re, im = 0) => ({ re, im });
const cadd = (a, b) => C(a.re + b.re, a.im + b.im), csub = (a, b) => C(a.re - b.re, a.im - b.im);
const cmul = (a, b) => C(a.re * b.re - a.im * b.im, a.re * b.im + a.im * b.re);
const cdiv = (a, b) => { const d = b.re * b.re + b.im * b.im; return C((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d); };
const horner = (cs, z) => cs.reduce((acc, c) => cadd(cmul(acc, z), C(c)), C(0));
function polyRoots(cs) { // coefficients highest power first → roots: real ones ascending, then complex
  cs = cs.map(F);
  while (cs.length && cs[0] === 0) cs.shift();
  const n = cs.length - 1;
  if (n < 1) throw new Error("roots needs a polynomial of degree 1 or more: roots(1, 0, -2) means x^2 - 2");
  const a = cs.map(c => c / cs[0]);
  let z = Array.from({ length: n }, (_, k) => { let w = C(1); for (let i = 0; i < k; i++) w = cmul(w, C(0.4, 0.9)); return w; });
  for (let it = 0; it < 2000; it++) { // Durand–Kerner
    let delta = 0;
    z = z.map((zi, i) => { let den = C(1); z.forEach((zj, j) => { if (j !== i) den = cmul(den, csub(zi, zj)); }); const w = cdiv(horner(a, zi), den); delta = Math.max(delta, Math.hypot(w.re, w.im)); return csub(zi, w); });
    if (delta < 1e-16) break;
  }
  const d = a.slice(0, -1).map((c, i) => c * (n - i)); // polish each root with Newton steps
  z = z.map(r => { for (let i = 0; i < 20; i++) { const df = horner(d, r); if (!df.re && !df.im) break; r = csub(r, cdiv(horner(a, r), df)); } return r; });
  const real = [], cplx = [];
  for (const r of z) (Math.abs(r.im) <= 1e-9 * Math.max(1, Math.hypot(r.re, r.im)) ? real.push(clean(r.re, 1e-9)) : cplx.push(C(clean(r.re, 1e-9), clean(r.im, 1e-9))));
  return [...real.sort((p, q) => p - q), ...cplx.sort((p, q) => p.re - q.re || q.im - p.im)];
}

/* ---------- showing results ---------- */
const fmtF = x => (Number.isNaN(x) ? "undefined" : !Number.isFinite(x) ? (x > 0 ? "inf" : "-inf") : String(Number(x.toPrecision(15))));
const digitsOf = n => { const s = n.toString(); return s.length > 2000 ? `${s.slice(0, 50)}…${s.slice(-20)} (${s.replace("-", "").length} digits)` : s; };
function fmtQ(q) {
  if (q.d === 1n) return digitsOf(q.n);
  let d = q.d, two = 0, five = 0;
  while (d % 2n === 0n) { d /= 2n; two++; }
  while (d % 5n === 0n) { d /= 5n; five++; }
  const k = Math.max(two, five);
  if (d === 1n && k <= 40) { // a decimal that ends: show it exactly
    const s = absB(q.n * 10n ** BigInt(k) / q.d).toString().padStart(k + 1, "0");
    return (q.n < 0n ? "-" : "") + s.slice(0, -k) + "." + s.slice(-k);
  }
  return bits(q.n) + bits(q.d) > 120 ? `≈ ${fmtF(qnum(q))}` : `${q.n}/${q.d} (≈ ${fmtF(qnum(q))})`;
}
function show(v) {
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return "[" + v.map(show).join(", ") + "]";
  if (isQ(v)) return fmtQ(v);
  if (typeof v === "number") return fmtF(v);
  if (v && typeof v.re === "number") return `${fmtF(v.re)} ${v.im < 0 ? "-" : "+"} ${fmtF(Math.abs(v.im))}i`;
  return String(v);
}

/* ---------- functions ---------- */
const listOf = (args, name) => { const xs = args.length === 1 && Array.isArray(args[0]) ? args[0] : args; if (!xs.length) throw new Error(`${name} needs at least one number`); if (xs.some(Array.isArray)) throw new Error(`${name} takes a flat list of numbers`); return xs.map(nb); };
const real = (name, fn) => function self(...a) { // a float function, applied to each item of a list
  if (Array.isArray(a[0])) return a[0].map(x => self(x, ...a.slice(1)));
  const r = fn(...a.map(F));
  if (Number.isNaN(r)) throw undef(`${name} isn't defined there: ${name}(${a.map(x => show(nb(x))).join(", ")})`);
  return r;
};
const trig = (name, fn) => real(name, x => { const r = fn(x); return Math.abs(r) < 1e-15 * Math.max(1, Math.abs(x)) && Math.abs(x) > 1e-6 ? 0 : r; }); // sin(pi) is 0, not 1.2e-16
const exactOr = (k, fallback) => x => { x = nb(x); if (Array.isArray(x)) return x.map(exactOr(k, fallback)); return (isQ(x) && exactRoot(x, k)) || fallback(x); };
const sortNums = xs => [...xs].sort((a, b) => (compare("<", a, b) ? -1 : compare(">", a, b) ? 1 : 0));
const total = xs => xs.reduce((s, x) => arith("+", s, x), ZERO);
const mean = xs => arith("/", total(xs), Q(BigInt(xs.length)));
const variance = (xs, sample) => { if (sample && xs.length < 2) throw new Error("a sample needs at least 2 numbers"); const m = mean(xs); return arith("/", total(xs.map(x => pow(arith("-", x, m), Q(2n)))), Q(BigInt(xs.length - (sample ? 1 : 0)))); };
const sqrtV = exactOr(2n, x => { const f = F(x); if (f < 0) throw undef("the square root of a negative number isn't real"); return Math.sqrt(f); });
const roundTo = (x, digits = ZERO) => { // half away from zero, exactly
  x = nb(x);
  if (Array.isArray(x)) return x.map(v => roundTo(v, digits));
  const k = intOf(digits, "a whole number of digits"), q = toQ(x), s = 10n ** absB(k), m = k >= 0n ? QOPS["*"](q, Q(s)) : QOPS["/"](q, Q(s));
  const r = floorQ(QOPS["+"](Q(absB(m.n), m.d), Q(1n, 2n))) * (m.n < 0n ? -1n : 1n);
  return k >= 0n ? Q(r, s) : Q(r * s);
};
const two = (xs, ys, name) => { if (!isVec(xs) || !isVec(ys) || xs.length !== ys.length || xs.length < 2) throw new Error(`${name} takes two lists of the same length, like ${name}([1, 2, 3], [2, 4, 7])`); return [xs.map(F), ys.map(F)]; };
function linreg(xs, ys) {
  [xs, ys] = two(xs, ys, "linreg");
  const n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
  let sxy = 0, sxx = 0, syy = 0;
  xs.forEach((x, i) => { sxy += (x - mx) * (ys[i] - my); sxx += (x - mx) ** 2; syy += (ys[i] - my) ** 2; });
  if (!sxx) throw new Error("linreg needs at least two different x values");
  const m = sxy / sxx;
  return `slope = ${fmtF(clean(m))}, intercept = ${fmtF(clean(my - m * mx))}, r² = ${fmtF(syy ? clean(sxy * sxy / (sxx * syy)) : 1)}`;
}
const FUNCS = Object.assign(Object.create(null), { // no prototype: toString or constructor aren't functions here
  sqrt: sqrtV,
  cbrt: exactOr(3n, x => Math.cbrt(F(x))),
  root: (x, n) => { const k = intOf(n, "a whole-number root"); if (k < 1n) throw new Error("root(x, n) needs n ≥ 1"); return pow(x, Q(1n, k)); },
  abs: x => { x = nb(x); return Array.isArray(x) ? x.map(FUNCS.abs) : isQ(x) ? Q(absB(x.n), x.d) : Math.abs(F(x)); },
  sign: x => { x = nb(x); return isQ(x) ? Q(BigInt(Math.sign(Number(x.n)))) : Math.sign(F(x)); },
  exp: real("exp", Math.exp), ln: real("ln", x => (x < 0 ? NaN : Math.log(x))),
  log: real("log", (x, b) => (x < 0 ? NaN : b === undefined ? Math.log10(x) : Math.log(x) / Math.log(b))), log10: real("log10", Math.log10), log2: real("log2", Math.log2),
  sin: trig("sin", Math.sin), cos: trig("cos", Math.cos), tan: trig("tan", Math.tan),
  sec: real("sec", x => 1 / Math.cos(x)), csc: real("csc", x => 1 / Math.sin(x)), cot: real("cot", x => 1 / Math.tan(x)),
  asin: real("asin", Math.asin), acos: real("acos", Math.acos), atan: real("atan", Math.atan), atan2: real("atan2", Math.atan2),
  sinh: real("sinh", Math.sinh), cosh: real("cosh", Math.cosh), tanh: real("tanh", Math.tanh),
  asinh: real("asinh", Math.asinh), acosh: real("acosh", Math.acosh), atanh: real("atanh", Math.atanh),
  deg: real("deg", x => x * 180 / Math.PI), rad: real("rad", x => x * Math.PI / 180),
  floor: x => { x = nb(x); return Array.isArray(x) ? x.map(FUNCS.floor) : Q(floorQ(toQ(x))); },
  ceil: x => neg(FUNCS.floor(neg(x))),
  trunc: x => { x = nb(x); return Array.isArray(x) ? x.map(FUNCS.trunc) : Q(toQ(x).n / toQ(x).d); },
  round: roundTo,
  min: (...a) => sortNums(listOf(a, "min"))[0], max: (...a) => sortNums(listOf(a, "max")).at(-1),
  mod: (a, b) => arith("%", a, b),
  gcd: (...a) => Q(listOf(a, "gcd").map(x => intOf(x)).reduce(gcdB)),
  lcm: (...a) => Q(listOf(a, "lcm").map(x => intOf(x)).reduce((p, q) => (p && q ? absB(p * q) / gcdB(p, q) : 0n))),
  ncr: (n, k) => { n = intOf(n); k = intOf(k); if (k < 0n || k > n) return ZERO; if (k > n - k) k = n - k; let r = 1n; for (let i = 1n; i <= k; i++) { tick(); r = r * (n - k + i) / i; } return Q(r); },
  npr: (n, k) => { n = intOf(n); k = intOf(k); if (k < 0n || k > n) return ZERO; let r = 1n; for (let i = 0n; i < k; i++) { tick(); r *= n - i; } return Q(r); },
  factorial: fact,
  fib: n => { n = intOf(n); if (n < 0n || n > 250000n) throw new Error("fib(n) works for n from 0 to 250000"); return Q(fib(n)[0]); },
  isprime: n => isPrime(intOf(n)),
  nextprime: n => { let k = intOf(n) + 1n; if (k < 2n) k = 2n; while (!isPrime(k)) { tick(); k++; } return Q(k); },
  prevprime: n => { let k = intOf(n) - 1n; while (k >= 2n && !isPrime(k)) { tick(); k--; } if (k < 2n) throw new Error("there's no prime below 2"); return Q(k); },
  factor: n => { n = intOf(n); if (n === 0n) return "0"; const f = factorize(absB(n)); const s = [...f].map(([p, e]) => (e > 1 ? `${p}^${e}` : `${p}`)).join(" × ") || "1"; return n < 0n ? `-1 × ${s}` : s; },
  divisors: n => {
    let ds = [1n];
    for (const [p, e] of factorize(posInt(n, "divisors"))) { const next = []; for (const d of ds) for (let i = 0, q = 1n; i <= e; i++, q *= p) next.push(d * q); ds = next; if (ds.length > 100000) throw new Error("more than 100,000 divisors"); }
    return ds.sort((a, b) => (a < b ? -1 : 1)).map(d => Q(d));
  },
  totient: n => { let r = posInt(n, "totient"); for (const p of factorize(r).keys()) r = r / p * (p - 1n); return Q(r); },
  primes: (a, b) => { // the primes up to a, or from a to b
    let lo = b === undefined ? 2n : intOf(a), hi = intOf(b === undefined ? a : b);
    if (hi - lo > 1000000n) throw new Error("primes lists up to a million numbers at a time: use primepi to count more");
    const out = []; for (let k = lo < 2n ? 2n : lo; k <= hi; k++) { tick(); if (isPrime(k)) out.push(Q(k)); } return out;
  },
  primepi: n => { const m = Number(intOf(n)); if (m > 2e7) throw new Error("primepi counts up to 20 million"); if (m < 2) return ZERO; const s = new Uint8Array(m + 1); let c = 0; for (let i = 2; i <= m; i++) if (!s[i]) { c++; for (let j = i * i; j <= m; j += i) s[j] = 1; } return Q(BigInt(c)); },
  base: (n, b) => { const k = Number(intOf(b)); if (k < 2 || k > 36) throw new Error("base(n, b) takes a base from 2 to 36"); return intOf(n).toString(k); },
  gamma: real("gamma", gamma), erf: real("erf", x => 1 - erfc(x)), erfc: real("erfc", erfc),
  normcdf: real("normcdf", normcdf), normpdf: real("normpdf", (x, mu = 0, s = 1) => Math.exp(-(((x - mu) / s) ** 2) / 2) / (s * Math.sqrt(2 * Math.PI))), norminv: real("norminv", norminv),
  mean: (...a) => mean(listOf(a, "mean")),
  median: (...a) => { const xs = sortNums(listOf(a, "median")), m = xs.length >> 1; return xs.length % 2 ? xs[m] : mean([xs[m - 1], xs[m]]); },
  mode: (...a) => { const c = new Map(); for (const x of listOf(a, "mode")) { const k = show(x); c.set(k, [x, (c.get(k)?.[1] || 0) + 1]); } const top = Math.max(...[...c.values()].map(v => v[1])), m = [...c.values()].filter(v => v[1] === top).map(v => v[0]); return m.length === 1 ? m[0] : m; },
  var: (...a) => variance(listOf(a, "var"), true), pvar: (...a) => variance(listOf(a, "pvar"), false),
  stdev: (...a) => sqrtV(variance(listOf(a, "stdev"), true)), pstdev: (...a) => sqrtV(variance(listOf(a, "pstdev"), false)),
  count: (...a) => Q(BigInt(listOf(a, "count").length)), len: (...a) => Q(BigInt(listOf(a, "len").length)),
  sort: (...a) => sortNums(listOf(a, "sort")),
  percentile: (xs, p) => { const s = sortNums(listOf([xs], "percentile")).map(F), r = F(p) / 100 * (s.length - 1), i = Math.floor(r); if (!(r >= 0 && r <= s.length - 1)) throw new Error("percentile(list, p) takes p from 0 to 100"); return clean(i + 1 < s.length ? s[i] + (r - i) * (s[i + 1] - s[i]) : s[i]); },
  corr: (xs, ys) => { [xs, ys] = two(xs, ys, "corr"); const n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n; let a = 0, b = 0, c = 0; xs.forEach((x, i) => { a += (x - mx) * (ys[i] - my); b += (x - mx) ** 2; c += (ys[i] - my) ** 2; }); return clean(a / Math.sqrt(b * c)); },
  linreg,
  det: A => gaussJordan(square(A, "det"), A.length).det,
  inv,
  transpose: A => { if (!isMat(A)) throw new Error("transpose needs a matrix"); return A[0].map((_, j) => A.map(r => r[j])); },
  trace: A => total(square(A, "trace").map((r, i) => r[i])),
  rank: A => { if (!isMat(A)) throw new Error("rank needs a matrix"); return Q(BigInt(gaussJordan(A, A[0].length).rank)); },
  identity: n => identity(Number(posInt(n, "identity"))),
  linsolve,
  dot: (u, v) => { if (!isVec(u) || !isVec(v) || u.length !== v.length) throw new Error("dot takes two lists of the same length"); return total(u.map((x, i) => arith("*", x, v[i]))); },
  cross: (u, v) => { if (!isVec(u) || !isVec(v) || u.length !== 3 || v.length !== 3) throw new Error("cross takes two lists of 3 numbers"); const m = (a, b, c, d) => arith("-", arith("*", a, b), arith("*", c, d)); return [m(u[1], v[2], u[2], v[1]), m(u[2], v[0], u[0], v[2]), m(u[0], v[1], u[1], v[0])]; },
  norm: v => { if (!isVec(v)) throw new Error("norm takes a list of numbers"); return sqrtV(total(v.map(x => pow(x, Q(2n))))); },
  roots: (...a) => polyRoots(listOf(a, "roots")),
});
FUNCS.binomial = FUNCS.choose = FUNCS.ncr; FUNCS.perm = FUNCS.npr; FUNCS.eye = FUNCS.identity; FUNCS.avg = FUNCS.mean; FUNCS.std = FUNCS.stdev;
const CONSTS = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI, phi: (1 + Math.sqrt(5)) / 2, inf: Infinity, infinity: Infinity, true: true, false: false };

/* ---------- reading the input ---------- */
const TOKEN = /[ \t\r]*(?:(0x[0-9a-f]+|0b[01]+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|([a-z_]\w*)|(\*\*|==|!=|<=|>=|[-+*/^%!()[\],;=<>|√\n]))/iy;
function lex(src) { // tokens, split into statements at new lines and ; outside brackets
  src = src.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-").replace(/π/g, "pi").replace(/²/g, "^2").replace(/³/g, "^3").replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/≠/g, "!=");
  const toks = [];
  for (let i = 0; i < src.length;) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(src);
    if (!m) { if (/^\s*$/.test(src.slice(i))) break; throw new Error(`can't read "${src.slice(i).trim().slice(0, 12)}"`); }
    const text = m[1] || m[2] || m[3], s = TOKEN.lastIndex - text.length;
    toks.push(m[1] ? { t: "num", v: parseNum(m[1]), s, e: TOKEN.lastIndex } : m[2] ? { t: "id", v: m[2], s, e: TOKEN.lastIndex } : { t: text === "**" ? "^" : text, s, e: TOKEN.lastIndex });
    i = TOKEN.lastIndex;
  }
  const groups = [[]];
  let depth = 0;
  for (const t of toks) {
    if (t.t === "(" || t.t === "[") depth++;
    if (t.t === ")" || t.t === "]") depth = Math.max(0, depth - 1);
    if ((t.t === "\n" || t.t === ";") && depth === 0) groups.push([]);
    else if (t.t !== "\n") groups.at(-1).push(t);
  }
  return groups.filter(g => g.length);
}
function parse(toks) { // one statement: name = expr, f(x, y) = expr, or an expression (a bare equation gets solved)
  let p = 0;
  const peek = () => toks[p], is = t => toks[p]?.t === t, next = () => toks[p++];
  const what = t => (t ? (t.t === "num" ? show(t.v) : t.t === "id" ? t.v : t.t) : "the end");
  const want = t => { if (!is(t)) throw new Error(`expected "${t}" but found "${what(peek())}"`); return next(); };
  const list = end => { const items = [arg()]; while (is(",")) { next(); items.push(arg()); } want(end); return items; };
  const arg = () => { const a = expr(); if (is("=")) { next(); return { k: "eq", a, b: expr() }; } return a; };
  function primary() {
    const t = next();
    if (!t) throw new Error("the expression ends too soon");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "id") {
      if (is("(")) { next(); return { k: "call", name: t.v, args: is(")") ? (next(), []) : list(")") }; }
      return { k: "var", name: t.v };
    }
    if (t.t === "(") { const e = expr(); want(")"); return e; }
    if (t.t === "[") return { k: "list", items: is("]") ? (next(), []) : list("]") };
    if (t.t === "|") { const e = expr(); want("|"); return { k: "call", name: "abs", args: [e] }; }
    if (t.t === "√") return { k: "call", name: "sqrt", args: [postfix()] };
    throw new Error(`unexpected "${what(t)}"`);
  }
  function postfix() { let e = primary(); while (is("!")) { next(); e = { k: "fact", a: e }; } return e; }
  function power() { const b = postfix(); if (is("^")) { next(); return { k: "pow", a: b, b: unary() }; } return b; }
  function unary() { if (is("-")) { next(); return { k: "neg", a: unary() }; } if (is("+")) { next(); return unary(); } return power(); }
  const implicit = () => { const prev = toks[p - 1]?.t, nx = peek()?.t; return ["num", ")", "id"].includes(prev) && ["id", "(", "√"].includes(nx); }; // 2x, 3(x + 1), (a)(b)
  function mul() {
    let e = unary();
    for (;;) {
      if (is("*") || is("/") || is("%")) { const op = next().t; e = { k: "bin", op, a: e, b: unary() }; }
      else if (is("id") && /^mod$/i.test(peek().v) && toks[p + 1] && toks[p + 1].t !== "(") { next(); e = { k: "bin", op: "%", a: e, b: unary() }; } // 2^200 mod 7
      else if (implicit()) e = { k: "bin", op: "*", a: e, b: power() };
      else return e;
    }
  }
  function add() { let e = mul(); while (is("+") || is("-")) { const op = next().t; e = { k: "bin", op, a: e, b: mul() }; } return e; }
  function expr() { const a = add(); for (const op of ["<", ">", "<=", ">=", "==", "!="]) if (is(op)) { next(); return { k: "cmp", op, a, b: add() }; } return a; }
  let st;
  if (is("id") && toks[1]?.t === "=") { const name = next().v; next(); st = { k: "set", name, e: expr() }; }
  else if (is("id") && toks[1]?.t === "(") { // f(x, y) = …
    let q = 2;
    const params = [];
    while (toks[q]?.t === "id") { params.push(toks[q].v); q++; if (toks[q]?.t === ",") q++; else break; }
    if (toks[q]?.t === ")" && toks[q + 1]?.t === "=") { const name = toks[0].v; p = q + 2; st = { k: "def", name, params, e: expr() }; }
  }
  st ??= arg();
  if (p < toks.length) throw new Error(`unexpected "${what(peek())}"`);
  return st;
}

/* ---------- evaluating ---------- */
export function calc(src) {
  src = String(src ?? "");
  if (!src.trim()) return { output: "Error: give an expression, like (3 + 4) * 2", summary: "nothing to work out", error: true };
  if (src.length > 20000) return { output: "Error: that's too long (20,000 characters at most).", summary: "too long", error: true };
  deadline = Date.now() + BUDGET_MS; steps = 0;
  const vars = Object.assign(Object.create(null), CONSTS), fns = Object.create(null), lines = [];
  let depth = 0, errors = 0, last = "";
  const is = s => (s.startsWith("≈") ? " " : " = ") + s;
  const varName = (n, what = "the variable") => { if (n?.k !== "var") throw new Error(`name ${what} with a plain name, like x`); return n.name; };
  const difference = n => (n.k === "eq" ? { k: "bin", op: "-", a: n.a, b: n.b } : n);
  const at = (e, s) => { try { return F(ev(e, s)); } catch (err) { if (err.undef) return NaN; throw err; } }; // a point where it isn't defined, like 1/x at 0
  const fnOf = (expr, x, sc) => { const s = Object.create(sc), e = difference(expr); return t => { s[x] = t; return at(e, s); }; };
  const num = (n, sc) => F(ev(n, sc));
  const LAZY = Object.assign(Object.create(null), { // these take the expression itself, with a variable to vary
    solve(a, sc) {
      if (a.length < 2) throw new Error("solve needs the equation and the variable: solve(x^2 = 2, x)");
      const x = varName(a[1]), g = fnOf(a[0], x, sc), lim = a.slice(2).map(n => num(n, sc));
      if (lim.length === 1) { const r = secant(g, lim[0]); if (r === null) throw new Error(`no solution found near ${fmtF(lim[0])}`); return r; }
      const [lo, hi] = lim.length >= 2 ? lim : [-1000, 1000], rs = findRoots(g, lo, hi);
      return rs.length === 1 ? rs[0] : rs.length ? rs : `no real solution between ${fmtF(lo)} and ${fmtF(hi)}`;
    },
    nsolve(a, sc) {
      const [E, V, G] = a;
      if (E?.k !== "list" || V?.k !== "list") throw new Error("nsolve takes lists: nsolve([x + y = 3, x*y = 2], [x, y], [0, 1])");
      const names = V.items.map(v => varName(v)), m = names.length;
      if (E.items.length !== m) throw new Error(`give as many equations as unknowns (${E.items.length} equations, ${m} unknowns)`);
      let x = G ? ev(G, sc) : Array(m).fill(1);
      if (!isVec(x) || x.length !== m) throw new Error(`give ${m} starting guesses, like [${Array(m).fill(1).join(", ")}]`);
      x = x.map(F);
      const s = Object.create(sc), es = E.items.map(difference), fv = p => { names.forEach((nm, i) => { s[nm] = p[i]; }); return es.map(e => at(e, s)); };
      let fx = fv(x), norm = Math.hypot(...fx);
      for (let it = 0; it < 200 && norm > 1e-15; it++) { // Newton with a numeric Jacobian, halving steps that don't help
        const J = fx.map(() => []);
        names.forEach((_, j) => { const h = 1e-7 * Math.max(1, Math.abs(x[j])), xp = x.slice(); xp[j] += h; fv(xp).forEach((v, i) => { J[i][j] = (v - fx[i]) / h; }); });
        const dx = gaussF(J, fx.map(v => -v));
        if (!dx) break;
        let t = 1, xn, fn, nn;
        do { xn = x.map((v, i) => v + t * dx[i]); fn = fv(xn); nn = Math.hypot(...fn); t /= 2; } while (!(nn < norm) && t > 1e-8);
        if (!(nn < norm)) break;
        x = xn; fx = fn; norm = nn;
      }
      if (!(norm < 1e-8)) throw new Error(`no solution found from that starting guess (closest: ${names.map((nm, i) => `${nm} = ${fmtF(x[i])}`).join(", ")}); try another guess`);
      return names.map((nm, i) => `${nm} = ${fmtF(clean(x[i], 1e-10))}`).join(", ");
    },
    integrate(a, sc) {
      if (a.length !== 4) throw new Error("integrate(expression, x, from, to), like integrate(x^2, x, 0, 3)");
      return integrate(fnOf(a[0], varName(a[1]), sc), num(a[2], sc), num(a[3], sc));
    },
    diff(a, sc) {
      if (a.length < 3) throw new Error("diff(expression, x, at), like diff(x^3, x, 2); add a 4th number for higher derivatives");
      const order = a[3] ? Number(intOf(ev(a[3], sc))) : 1;
      if (order < 1 || order > 4) throw new Error("diff works out derivatives 1 to 4");
      return clean(deriv(fnOf(a[0], varName(a[1]), sc), num(a[2], sc), order), order > 1 ? 1e-6 : 1e-9);
    },
    limit(a, sc) {
      if (a.length !== 3) throw new Error("limit(expression, x, approaching), like limit(sin(x)/x, x, 0)");
      return limitOf(fnOf(a[0], varName(a[1]), sc), num(a[2], sc));
    },
    sum(a, sc) { return series(a, sc, "sum"); },
    prod(a, sc) { return series(a, sc, "prod"); },
    seq(a, sc) {
      if (a.length < 4) throw new Error("seq(expression, k, from, to[, step]), like seq(k^2, k, 1, 10)");
      const k = varName(a[1], "the counter"), lo = toQ(ev(a[2], sc)), hi = toQ(ev(a[3], sc)), step = a[4] ? toQ(ev(a[4], sc)) : ONE;
      if (step.n === 0n) throw new Error("the step can't be 0");
      const s = Object.create(sc), out = [];
      for (let v = lo; step.n > 0n ? compare("<=", v, hi) : compare(">=", v, hi); v = QOPS["+"](v, step)) { if (out.length >= 100000) throw new Error("more than 100,000 items"); s[k] = v; out.push(ev(a[0], s)); }
      return out;
    },
    if(a, sc) {
      if (a.length !== 3) throw new Error("if(condition, then, otherwise)");
      const c = nb(ev(a[0], sc));
      return ev((isQ(c) ? c.n !== 0n : F(c) !== 0) ? a[1] : a[2], sc);
    },
  });
  function series(a, sc, kind) { // sum/prod of a list, or of an expression over k = from..to
    if (a.length !== 4 || a[1].k !== "var") { const xs = listOf(a.map(n => ev(n, sc)), kind); return kind === "sum" ? total(xs) : xs.reduce((s, x) => arith("*", s, x), ONE); }
    const k = a[1].name, lo = intOf(ev(a[2], sc), "a whole-number start"), end = ev(a[3], sc), s = Object.create(sc);
    if (end === Infinity) {
      if (kind === "prod") throw new Error("prod needs a finite end");
      return infiniteSum(t => { s[k] = t; return F(ev(a[0], s)); }, Number(lo));
    }
    const hi = intOf(end, "a whole-number end, or inf");
    if (hi - lo > 10000000n) throw new Error("more than 10 million terms: use inf for an endless sum, or a formula");
    let acc = kind === "sum" ? ZERO : ONE;
    for (let i = lo; i <= hi; i++) {
      s[k] = Q(i);
      acc = arith(kind === "sum" ? "+" : "*", acc, ev(a[0], s));
      if (isQ(acc) && bits(acc.d) + bits(acc.n) > (kind === "sum" ? 4096 : MAX_BITS)) { if (kind === "prod") throw new Error("the product gets too big to work out exactly"); acc = qnum(acc); } // sums of fractions: go decimal before the denominator explodes
    }
    return acc;
  }
  function ev(n, sc) {
    tick();
    switch (n.k) {
      case "num": return n.v;
      case "var": {
        const v = sc[n.name];
        if (v !== undefined) return v;
        throw new Error(FUNCS[n.name.toLowerCase()] || LAZY[n.name.toLowerCase()] || fns[n.name] ? `${n.name} is a function: write ${n.name}(…)` : `unknown name "${n.name}"`);
      }
      case "neg": return neg(ev(n.a, sc));
      case "bin": return arith(n.op, ev(n.a, sc), ev(n.b, sc));
      case "pow": return pow(ev(n.a, sc), ev(n.b, sc));
      case "fact": return fact(ev(n.a, sc));
      case "cmp": return compare(n.op, ev(n.a, sc), ev(n.b, sc));
      case "list": return n.items.map(x => ev(x, sc));
      case "eq": throw new Error("an equation (=) only works on its own line or inside solve and nsolve; to compare two values, use ==");
      case "call": {
        const user = fns[n.name];
        if (user) {
          if (n.args.length !== user.params.length) throw new Error(`${n.name} takes ${user.params.length} input${user.params.length === 1 ? "" : "s"}`);
          const s = Object.create(vars);
          user.params.forEach((q, i) => { s[q] = ev(n.args[i], sc); });
          if (++depth > 300) throw new Error(`${n.name} calls itself too deeply`);
          try { return ev(user.e, s); } finally { depth--; }
        }
        const name = n.name.toLowerCase();
        if (LAZY[name]) return LAZY[name](n.args, sc);
        if (!FUNCS[name]) throw new Error(`unknown function "${n.name}"`);
        return FUNCS[name](...n.args.map(x => ev(x, sc)));
      }
    }
    throw new Error("can't work that out");
  }
  const free = (n, out = new Set()) => { // names in an equation that have no value yet
    if (!n || typeof n !== "object") return out;
    if (n.k === "var" && vars[n.name] === undefined) out.add(n.name);
    for (const c of [n.a, n.b, ...(n.items || []), ...(n.args || [])]) free(c, out);
    return out;
  };
  let groups;
  try { groups = lex(src); } catch (e) { return { output: `Error: ${e.message}`, summary: "couldn't read it", error: true }; }
  for (const g of groups) {
    const text = src.slice(g[0].s, g.at(-1).e).trim();
    try {
      const st = parse(g);
      if (st.k === "def") {
        if (st.name.startsWith("__") || FUNCS[st.name.toLowerCase()] || LAZY[st.name.toLowerCase()]) throw new Error(`${st.name} is a built-in function: pick another name`);
        fns[st.name] = st; lines.push(`${text} (defined)`); continue;
      }
      if (st.k === "set") {
        if (st.name.startsWith("__")) throw new Error("pick another name");
        const v = ev(st.e, vars); vars[st.name] = vars.ans = v; lines.push(`${st.name}${is(last = show(v))}`); continue;
      }
      if (st.k === "eq") { // a bare equation: solve it for its one unknown
        const unknown = [...free(st)];
        if (unknown.length === 1) { const v = LAZY.solve([st, { k: "var", name: unknown[0] }], vars); lines.push(`${text} → ${unknown[0]}${is(last = show(v))}`); continue; }
        if (!unknown.length) { lines.push(`${text} → ${last = String(compare("==", ev(st.a, vars), ev(st.b, vars)))}`); continue; }
        throw new Error(`this equation has ${unknown.length} unknowns (${unknown.join(", ")}): give the others values first, or use nsolve for a system`);
      }
      const v = ev(st, vars);
      vars.ans = v;
      lines.push(`${text}${is(last = show(v))}`);
    } catch (e) {
      errors++;
      lines.push(`${text} → error: ${e instanceof RangeError ? "too big or too deep to work out" : e.message}`);
    }
  }
  const summary = errors === lines.length ? "error" : lines.length === 1 ? (last.length > 60 ? last.slice(0, 59) + "…" : last) : `${lines.length} results${errors ? ` · ${errors} error${errors > 1 ? "s" : ""}` : ""}`;
  return { output: lines.join("\n"), summary, error: errors > 0 };
}
