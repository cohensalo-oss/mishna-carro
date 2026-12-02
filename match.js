import { METRIC } from './metric.js';

// Compara a repetição do usuário com a gravação dele, som com som (sem passar por texto).
// Usa o timbre da fala (MFCC), que quase não depende da altura da voz: a melodia pode mudar.
const SR = 16000, N = 512, HOP = 320, WIN = 400, MELS = 26, CEPS = 12; // quadros de 20 ms
export const FRAME = HOP / SR;
export const RATE = SR;
// rigor: custo a partir do qual um trecho conta como erro, e quantos segundos de fala pulados contam
export const LEVELS = { lenient: { hard: 0.9, jump: 0.6, meanMax: 0.78 }, normal: { hard: 0.86, jump: 0.5 }, strict: { hard: 0.81, jump: 0.5, meanMax: 0.74 } };

// ---- características ----
const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2);
for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / N); sinT[i] = Math.sin((2 * Math.PI * i) / N); }
const ham = Float64Array.from({ length: WIN }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
function fft(re, im) {
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const h = len >> 1, st = N / len;
    for (let i = 0; i < N; i += len) for (let k = 0; k < h; k++) {
      const c = cosT[k * st], s = sinT[k * st], a = i + k, b = a + h;
      const xr = re[b] * c + im[b] * s, xi = im[b] * c - re[b] * s;
      re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
    }
  }
}
const mel = f => 2595 * Math.log10(1 + f / 700), imel = m => 700 * (10 ** (m / 2595) - 1);
const bank = (() => {
  const lo = mel(120), hi = mel(6800);
  const p = Array.from({ length: MELS + 2 }, (_, i) => (imel(lo + ((hi - lo) * i) / (MELS + 1)) * N) / SR);
  return Array.from({ length: MELS }, (_, m) => {
    const w = [];
    for (let k = Math.ceil(p[m]); k <= Math.floor(p[m + 2]); k++) {
      const v = k < p[m + 1] ? (k - p[m]) / (p[m + 1] - p[m]) : (p[m + 2] - k) / (p[m + 2] - p[m + 1]);
      if (v > 0) w.push([k, v]);
    }
    return w;
  });
})();
const dct = Array.from({ length: CEPS }, (_, c) => Float64Array.from({ length: MELS },
  (_, m) => Math.cos((Math.PI * (c + 1) * (m + 0.5)) / MELS) * (1 + (CEPS / 2) * Math.sin((Math.PI * (c + 1)) / CEPS))));

const quant = (arr, p) => { const s = Float64Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

// quadros com fala (com 1 quadro de folga de cada lado)
function voiced(en, thr) {
  const t = [];
  for (let i = 0; i < en.length; i++) if (Math.max(en[i], en[i - 1] ?? -1e9, en[i + 1] ?? -1e9) >= thr) t.push(i);
  return t;
}

// x: Float32Array a 16 kHz. Energia por banda de cada quadro + quais quadros são fala + ruído de fundo.
// speed: quantos quadros por quadro normal (> 1 para quem fala mais rápido)
export function analyze(x, speed = 1) {
  const hop = Math.round(HOP / speed), frame = hop / SR;
  const n = Math.max(0, Math.floor((x.length - WIN) / hop) + 1);
  const mels = [], en = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const re = new Float64Array(N), im = new Float64Array(N), o = i * hop;
    let e = 0;
    for (let k = 0; k < WIN; k++) {
      const s = x[o + k] - 0.97 * (o + k ? x[o + k - 1] : 0);
      e += s * s;
      re[k] = s * ham[k];
    }
    en[i] = 10 * Math.log10(e / WIN + 1e-12);
    fft(re, im);
    mels.push(Float64Array.from(bank, w => { let s = 0; for (const [k, v] of w) s += v * (re[k] * re[k] + im[k] * im[k]); return s; }));
  }
  if (!n) return { x, frame, mels, t: [], n, en, hi: 0, thr: 0, noise: new Float64Array(MELS), level: new Float64Array(MELS) };
  const lo = quant(en, 0.08), hi = quant(en, 0.85), thr = Math.max(lo + 0.3 * (hi - lo), hi - 30);
  const t = voiced(en, thr);
  const noise = Float64Array.from({ length: MELS }, (_, m) => quant(mels.map(r => r[m]), 0.08) * 1.5);
  const level = Float64Array.from({ length: MELS }, (_, m) => quant(t.map(i => mels[i][m]), 0.8) || 1e-9);
  return { x, frame, mels, t, n, en, hi, thr, noise, level };
}

// floor = ruído relativo ao nível da fala, por banda
// stat = quadros usados para a média e a variância
function vectors(A, floor, stat = A.t) {
  const { mels, t, n, level } = A;
  const ceps = mels.map(r => {
    const l = Float64Array.from(r, (e, m) => Math.log(e / level[m] + floor[m] + 1e-4));
    return dct.map(d => { let s = 0; for (let m = 0; m < MELS; m++) s += d[m] * l[m]; return s; });
  });
  const D = CEPS * 2, W = 0.7, mu = new Float64Array(D), sd = new Float64Array(D);
  const full = ceps.map((c, i) => {
    const a = ceps[Math.max(0, i - 2)], b = ceps[Math.min(n - 1, i + 2)];
    return [...c, ...c.map((_, k) => b[k] - a[k])];
  });
  for (const i of stat) for (let k = 0; k < D; k++) mu[k] += full[i][k] / (stat.length || 1);
  for (const i of stat) for (let k = 0; k < D; k++) sd[k] += (full[i][k] - mu[k]) ** 2 / (stat.length || 1);
  const z = full.map(f => Float32Array.from(f, (c, k) => ((c - mu[k]) / Math.sqrt(sd[k] + 1e-6)) * (k < CEPS ? 1 : W)));
  // cada quadro com o seu contexto, projetado nas direções que separam os sons e ignoram o que varia de uma leitura para outra
  return t.map(i => {
    const s = new Float32Array(CTX.length * CEPS + CEPS);
    let o = 0;
    for (const d of CTX) { const f = z[Math.max(0, Math.min(n - 1, i + d))]; for (let k = 0; k < (d ? CEPS : D); k++) s[o++] = f[k]; }
    return metric ? Float32Array.from(metric, r => { let v = 0; for (let k = 0; k < r.length; k++) v += r[k] * s[k]; return v; }) : s;
  });
}
const CTX = [-4, -2, 0, 2, 4];
let metric = METRIC;
// só para os testes
export function setMetric(m) { metric = m; }

// Prepara o par: os dois com o mesmo fundo de ruído (o maior dos dois), para o carro não parecer erro.
export function pair(A, B, stat) {
  const floor = Float64Array.from({ length: MELS }, (_, m) => Math.min(0.5, Math.max(A.noise[m] / A.level[m], B.noise[m] / B.level[m])));
  return [{ v: vectors(A, floor, stat), t: A.t, n: A.n }, { v: vectors(B, floor), t: B.t, n: B.n }];
}

// ---- comparação ----
// Custo relativo entre cada quadro de R e de Q: 1 = tão diferente quanto dois sons quaisquer; bem menor = o mesmo som.
function distances(R, Q, ctx) {
  const n = R.length, m = Q.length, D = new Float32Array(n * m), row = new Float64Array(n), col = new Float64Array(m);
  for (let i = 0; i < n; i++) {
    const a = R[i];
    for (let j = 0; j < m; j++) {
      const b = Q[j];
      let s = 0;
      for (let k = 0; k < a.length; k++) { const d = a[k] - b[k]; s += d * d; }
      s = Math.sqrt(s);
      D[i * m + j] = s; row[i] += s / m; col[j] += s / n;
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) D[i * m + j] /= 0.5 * (row[i] + col[j]);
  // média na diagonal (±ctx quadros): julga o som com o seu contexto, e não um instante solto
  const S = new Float32Array(n * m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    let s = 0, c = 0;
    for (let k = Math.max(-ctx, -i, -j), e = Math.min(ctx, n - 1 - i, m - 1 - j); k <= e; k++) { s += D[(i + k) * m + j + k]; c++; }
    S[i * m + j] = s / c;
  }
  return S;
}

// Alinha Q (repetição) com R (gravação, do começo do trecho até o fim da mishna). Cada quadro parecido soma pontos, cada
// quadro diferente tira: assim acha sozinho até onde o usuário leu, e ignora barulho antes e depois.
export function align(Ra, Qa, { pen = 0.12, ctx = 2, gain = 0.78, skipR = 0.25, skipQ = 0.04, full = false } = {}, stat) {
  const [R, Q] = pair(Ra, Qa, stat);
  const n = R.v.length, m = Q.v.length;
  const cost = new Float32Array(n).fill(NaN), q = new Int32Array(n).fill(-1);
  if (!n || !m) return { cost, q, end: 0 };
  const D = distances(R.v, Q.v, ctx);
  const C = new Float32Array(n * m), B = new Uint8Array(n * m); // 0 diagonal, 1 só R anda, 2 só Q anda, 3 começo
  let bi = 0, bj = 0, bv = -Infinity;
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const p = i * m + j, g = gain - D[p];
    let best = -(i * skipR + j * skipQ), b = 3;
    if (i && j && C[p - m - 1] > best) { best = C[p - m - 1]; b = 0; }
    if (i && C[p - m] - pen > best) { best = C[p - m] - pen; b = 1; }
    if (j && C[p - 1] - pen > best) { best = C[p - 1] - pen; b = 2; }
    // andar só de um lado não soma pontos (senão um quadro parado renderia)
    C[p] = best + (b === 0 || b === 3 ? g : Math.min(g, 0)); B[p] = b;
    const e = C[p] - (m - 1 - j) * skipQ - (full ? (n - 1 - i) * skipR : 0);
    if (e > bv) { bv = e; bi = i; bj = j; }
  }
  const end = bi + 1;
  for (let i = bi, j = bj; ;) {
    const d = D[i * m + j];
    if (Number.isNaN(cost[i]) || d < cost[i]) { cost[i] = d; q[i] = j; }
    const b = B[i * m + j];
    if (b === 3) break;
    if (b === 0) { i--; j--; } else if (b === 1) i--; else j--;
  }
  return { cost, q, end };
}

// Julga a repetição. ref, att = analyze(gravação da mishna), analyze(repetição). from/until = trecho pedido (s, na gravação).
// Devolve { endT: até onde leu (s), bad: [{ a, b (s na gravação), qa, qb (s na repetição ou -1), peak }], cost, score }
export function judge(ref, att, from, until, opt = {}) {
  let best = judgeAt(ref, att, from, until, opt);
  const ok = r => r.score >= 0.8 && !r.bad.some(b => b.hard);
  // ritmo diferente não é erro: se não encaixou, compara de novo com a velocidade ajustada
  if (best.silent || (ok(best) && best.pace > 0.85 && best.pace < 1.18)) return best;
  const tried = [1];
  for (const s of [best.pace, 1.3, 0.78]) {
    const v = Math.max(0.65, Math.min(1.6, s));
    if (tried.some(p => Math.abs(p / v - 1) < 0.1)) continue;
    tried.push(v);
    const r = judgeAt(ref, analyze(att.x, v), from, until, opt);
    if (!r.silent && r.mean < best.mean - 0.01) best = r;
  }
  return best;
}

function judgeAt(ref, att, from, until, { theta = 0.8, hard = 0.86, win = 13, edge = 0.25, jump = 0.5, slack = 0.45, skipMean = 0.8, grow = 0.02, meanMax = 0.76 } = {}) {
  // sons fracos que o barulho do carro esconderia na repetição não são julgados
  const thr = Math.max(ref.thr, Math.min(ref.hi - 4, ref.hi - (att.hi - att.thr) + 2));
  let t = voiced(ref.en, thr).filter(i => i * FRAME >= from - 0.05);
  // não falou (só barulho, ou bem menos som do que o trecho pede)
  const want = t.filter(i => i * FRAME <= until).length;
  if (!want || att.n < 10 || att.hi - quant(att.en, 0.08) < 6 || att.t.length < 0.25 * want) return { silent: true, endT: from, bad: [], frames: 0, score: 0 };
  // trechos longos: menos quadros por segundo, para caber na memória do celular
  const step = Math.ceil(Math.sqrt((t.length * att.t.length) / 4e6));
  if (step > 1) { t = t.filter((_, k) => k % step === 0); att = { ...att, t: att.t.filter((_, k) => k % step === 0) }; win = Math.ceil(win / step); }
  const R = { ...ref, t };
  const upTo = T => t.filter(i => i * FRAME <= T);
  let al = align(R, att, {}, upTo(until));
  let endT = al.end ? t[al.end - 1] * FRAME : from;
  if (endT > until + 1) { al = align(R, att, {}, upTo(endT)); endT = al.end ? t[al.end - 1] * FRAME : from; }
  // quadros que contam: o trecho pedido, e o que leu a mais
  const K = t.filter(i => i * FRAME <= Math.max(until, endT)).length;
  // sons fracos (fim de palavra sumindo, respiração) pesam menos
  const wt = t.slice(0, K).map(i => Math.max(0.15, Math.min(1, (ref.en[i] - (ref.hi - 26)) / 14)));
  const c = Array.from({ length: K }, (_, i) => (Number.isNaN(al.cost[i]) ? 1.05 : Math.min(al.cost[i], 1.3)));
  // nas pontas, um pedacinho que ficou de fora não é erro: o corte ali é estimado, e a voz vai sumindo
  const free = (i0, step2) => {
    let k = i0, s = 0;
    while (k >= 0 && k < K && Number.isNaN(al.cost[k])) { s += wt[k]; k += step2; }
    if (s * FRAME * step <= slack) for (let i = i0; i !== k; i += step2) { wt[i] = 0.15; c[i] = 0.6; }
  };
  free(0, 1);
  free(K - 1, -1);
  const sm = c.map((_, i) => { let s = 0, k = 0; for (let j = Math.max(0, i - win); j <= Math.min(K - 1, i + win); j++) { s += c[j] * wt[j]; k += wt[j]; } return s / k; });
  // trecho pulado: a gravação andou 'jump' s de fala e a repetição quase não andou
  const L = Math.round(jump / FRAME / step), skipped = new Uint8Array(K);
  for (let i = 0; i + L < K; i++) {
    if (al.q[i] < 0 || al.q[i + L] < 0 || al.q[i + L] - al.q[i] > 0.22 * L) continue;
    let s = 0;
    for (let j = i; j <= i + L; j++) s += c[j];
    if (s / (L + 1) > skipMean) skipped.fill(1, i, i + L + 1);
  }
  // quanto mais longa a leitura, mais chances de um lugar parecer errado por acaso
  hard += Math.max(0, grow * Math.log2((K * step * FRAME) / 6));
  const bad = [];
  for (let i = 0; i < K; i++) {
    if (sm[i] <= theta && !skipped[i]) continue;
    let j = i;
    while (j + 1 < K && (sm[j + 1] > theta || (sm[j + 2] ?? 0) > theta || skipped[j + 1])) j++;
    const peak = Math.max(...sm.slice(i, j + 1));
    const a = t[i] * FRAME, b = (t[j] + 1) * FRAME, skip = skipped.slice(i, j + 1).some(Boolean);
    // pontas do trecho: o corte da gravação ali é estimado
    const atEdge = (b < from + edge && from > 0) || a > until - edge && endT < until;
    if ((j - i) * step >= 6 && !atEdge) {
      let qi = i, qj = j;
      while (qi > 0 && al.q[qi] < 0) qi--;
      while (qj < K - 1 && al.q[qj] < 0) qj++;
      const qa = al.q[qi] < 0 ? -1 : att.t[al.q[qi]] * att.frame, qb = al.q[qj] < 0 ? -1 : (att.t[al.q[qj]] + 1) * att.frame;
      const r = { a, b, qa, qb, peak, n: j - i + 1, hard: peak >= hard || skip, skip }, l = bad.at(-1);
      // pedaços vizinhos são o mesmo erro
      if (l && a - l.b < 0.3) Object.assign(l, { b, qa: l.qa < 0 ? qa : l.qa, qb: qb < 0 ? l.qb : qb, peak: Math.max(l.peak, peak), n: l.n + r.n, hard: l.hard || r.hard, skip: l.skip && skip });
      else bad.push(r);
    }
    i = j;
  }
  const used = al.q.findLastIndex(q => q >= 0), first = al.q.findIndex(q => q >= 0);
  // ritmo: tempo na gravação / tempo na repetição
  const pace = used > first ? ((used - first) / Math.max(1, al.q[used] - al.q[first])) * (FRAME / att.frame) : 1;
  // no conjunto não parece este trecho: disse outra coisa
  const mean = c.reduce((a, b) => a + b, 0) / (K || 1);
  if (K && mean > meanMax && !bad.some(b => b.hard)) bad.splice(0, bad.length, { a: from, b: Math.min(until, t[K - 1] * FRAME), qa: -1, qb: -1, peak: mean, n: K, hard: true, skip: false });
  const badN = bad.reduce((s, r) => s + r.n, 0);
  return { silent: false, endT, bad, frames: K, score: K ? 1 - badN / K : 0, mean, pace };
}

// O usuário disse duas vezes a mesma coisa neste lugar? (então é o jeito dele de falar, e não um erro)
export function sameSaying(att1, [a1, b1], att2, [a2, b2], max = 0.66) {
  const part = (A, a, b) => ({ ...A, t: A.t.filter(i => i * FRAME >= a - 0.08 && i * FRAME <= b + 0.08) });
  const X = part(att1, a1, b1), Y = part(att2, a2, b2);
  if (a1 < 0 || a2 < 0 || b1 - a1 < 0.25 || b2 - a2 < 0.25 || X.t.length < 8 || Y.t.length < 8) return false;
  // compara dentro da repetição inteira (a escala "dois sons quaisquer" vem dela)
  const { cost } = align(X, att2, { full: true, skipQ: 0 }, X.t), { cost: own } = align(X, Y, { full: true }, X.t);
  const avg = c => { const v = [...c].filter(z => !Number.isNaN(z)); return v.length > 0.7 * c.length ? v.reduce((p, z) => p + z, 0) / v.length : 9; };
  return Math.min(avg(cost), 9) <= max && avg(own) <= max + 0.15;
}
