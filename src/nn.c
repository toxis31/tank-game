// Calculs lourds du réseau de neurones, compilés en WebAssembly SIMD par construire.py.
// Données rangées comme dans Keras : [exemple][ligne][colonne][canal].
// Une convolution devient un produit de matrices (im2col), comme une couche dense :
// tout le temps de calcul se retrouve donc dans matmul().

typedef float f32;
typedef unsigned int u32;
typedef float v4 __attribute__((vector_size(16), aligned(4)));
typedef int i4 __attribute__((vector_size(16), aligned(4)));
#define TOP(a, b) __builtin_wasm_pmax_f32x4(a, b)
#ifdef __wasm_relaxed_simd__ // a * b + c en une seule instruction
#define MADD(a, b, c) __builtin_wasm_relaxed_madd_f32x4(a, b, c)
#else
#define MADD(a, b, c) ((a) * (b) + (c))
#endif
#define EXPORT(name) __attribute__((export_name(#name)))
#define MIN(a, b) ((a) < (b) ? (a) : (b))
#define MAX(a, b) ((a) > (b) ? (a) : (b))
#define SPLAT(x) ((v4){(x), (x), (x), (x)})
#define LOAD(p) (*(const v4 *)(p))

static void clear(f32 *p, int n) { for (int i = 0; i < n; i++) p[i] = 0; }

// ---------- Produit de matrices ----------
// B est recopiée par panneaux de 8 colonnes, en blocs qui tiennent dans le cache.
enum { KC = 256, NC = 256 };
static f32 packed[NC * KC] __attribute__((aligned(16)));

// Cœur du calcul : 4 lignes x 8 colonnes gardées dans les registres du processeur.
static inline void kernel(int depth, const f32 *a, int ars, int acs, const f32 *b, f32 *c, int ldc) {
  v4 c00 = SPLAT(0), c01 = c00, c10 = c00, c11 = c00, c20 = c00, c21 = c00, c30 = c00, c31 = c00;
  const f32 *a1 = a + ars, *a2 = a1 + ars, *a3 = a2 + ars;
  for (int p = 0; p < depth; p++, b += 8, a += acs, a1 += acs, a2 += acs, a3 += acs) {
    const v4 b0 = LOAD(b), b1 = LOAD(b + 4);
    v4 x = SPLAT(*a); c00 = MADD(x, b0, c00); c01 = MADD(x, b1, c01);
    x = SPLAT(*a1); c10 = MADD(x, b0, c10); c11 = MADD(x, b1, c11);
    x = SPLAT(*a2); c20 = MADD(x, b0, c20); c21 = MADD(x, b1, c21);
    x = SPLAT(*a3); c30 = MADD(x, b0, c30); c31 = MADD(x, b1, c31);
  }
#define ADD(r, lo, hi) *(v4 *)(c + (r) * ldc) += lo; *(v4 *)(c + (r) * ldc + 4) += hi
  ADD(0, c00, c01); ADD(1, c10, c11); ADD(2, c20, c21); ADD(3, c30, c31);
}

// C[m][n] += A[m][k] · B[k][n].  A(i,p) = a[i*ars + p*acs] et B(p,j) = b[p*brs + j*bcs] :
// échanger les deux pas revient à transposer la matrice, sans la copier.
static void matmul(int m, int k, int n, const f32 *a, int ars, int acs,
                   const f32 *b, int brs, int bcs, f32 *c, int ldc) {
  for (int j0 = 0; j0 < n; j0 += NC) for (int p0 = 0; p0 < k; p0 += KC) {
    const int nc = MIN(NC, n - j0), kc = MIN(KC, k - p0);
    for (int j = 0; j < nc; j += 8) {
      const int width = MIN(8, nc - j);
      const f32 *from = b + p0 * brs + (j0 + j) * bcs;
      f32 *to = packed + j * kc;
      if (bcs == 1 && width == 8) {
        for (int p = 0; p < kc; p++, to += 8, from += brs) { *(v4 *)to = LOAD(from); *(v4 *)(to + 4) = LOAD(from + 4); }
        continue;
      }
      for (int p = 0; p < kc; p++, to += 8, from += brs) {
        for (int i = 0; i < width; i++) to[i] = from[i * bcs];
        for (int i = width; i < 8; i++) to[i] = 0;
      }
    }
    for (int j = 0; j < nc; j += 8) for (int i = 0; i < m; i += 4) {
      const int height = MIN(4, m - i), width = MIN(8, nc - j);
      const f32 *rows = a + i * ars + p0 * acs;
      f32 *out = c + i * ldc + j0 + j;
      if (height == 4 && width == 8) { kernel(kc, rows, ars, acs, packed + j * kc, out, ldc); continue; }
      f32 edge[32] = {0}; // bord de la matrice : on calcule un bloc entier et on en garde une partie
      if (height == 4) kernel(kc, rows, ars, acs, packed + j * kc, edge, 8);
      else for (int r = 0; r < height; r++) for (int p = 0; p < kc; p++) {
        const v4 x = SPLAT(rows[r * ars + p * acs]);
        *(v4 *)(edge + r * 8) += x * LOAD(packed + (j * kc) + p * 8);
        *(v4 *)(edge + r * 8 + 4) += x * LOAD(packed + (j * kc) + p * 8 + 4);
      }
      for (int r = 0; r < height; r++) for (int s = 0; s < width; s++) out[r * ldc + s] += edge[r * 8 + s];
    }
  }
}

// y += somme de count lignes : value[i] * line[i]. Quatre lignes par passage.
static inline void add_lines(int n, int count, const f32 *value, const f32 *const *line, f32 *y) {
  int i = 0;
  for (; i + 4 <= count; i += 4) {
    const f32 *a = line[i], *b = line[i + 1], *c = line[i + 2], *d = line[i + 3];
    const v4 va = SPLAT(value[i]), vb = SPLAT(value[i + 1]), vc = SPLAT(value[i + 2]), vd = SPLAT(value[i + 3]);
    int j = 0;
    for (; j + 4 <= n; j += 4) *(v4 *)(y + j) = MADD(vd, LOAD(d + j), MADD(vc, LOAD(c + j), MADD(vb, LOAD(b + j), MADD(va, LOAD(a + j), LOAD(y + j)))));
    for (; j < n; j++) y[j] += value[i] * a[j] + value[i + 1] * b[j] + value[i + 2] * c[j] + value[i + 3] * d[j];
  }
  for (; i < count; i++) {
    const v4 v = SPLAT(value[i]);
    int j = 0;
    for (; j + 4 <= n; j += 4) *(v4 *)(y + j) += v * LOAD(line[i] + j);
    for (; j < n; j++) y[j] += value[i] * line[i][j];
  }
}

static void fill_bias(int rows, int n, const f32 *restrict bias, f32 *restrict y) {
  for (int i = 0; i < rows; i++, y += n) for (int j = 0; j < n; j++) y[j] = bias[j];
}
static void sum_bias(int rows, int n, const f32 *restrict gy, f32 *restrict gb) {
  for (int i = 0; i < rows; i++, gy += n) for (int j = 0; j < n; j++) gb[j] += gy[j];
}

// ---------- Couche dense ----------
enum { SPARSE_MAX = 16384, COLUMNS = 64 };
static f32 values[SPARSE_MAX];
static const f32 *lines[SPARSE_MAX];

static int is_sparse(const f32 *x, int total) {
  int count = 0;
  for (int i = 0; i < total; i++) count += x[i] != 0;
  return count * 3 < total;
}

EXPORT(dense_forward)
void dense_forward(int n, int in, int out, const f32 *x, const f32 *w, const f32 *bias, f32 *y) {
  fill_bias(n, out, bias, y);
  if (in > SPARSE_MAX || (n >= 4 && !is_sparse(x, n * in))) { matmul(n, in, out, x, in, 1, w, out, 1, y, out); return; }
  // Entrée surtout nulle, ou quelques exemples seulement : on ne calcule que l'utile,
  // par tranches de colonnes pour que les poids restent dans le cache.
  for (int j = 0; j < out; j += COLUMNS) for (int b = 0; b < n; b++) {
    const f32 *row = x + b * in;
    int count = 0;
    for (int i = 0; i < in; i++) { if (row[i] == 0) continue; values[count] = row[i]; lines[count++] = w + i * out + j; }
    add_lines(MIN(COLUMNS, out - j), count, values, lines, y + b * out + j);
  }
}

// gx peut être nul : la première couche n'a personne à qui transmettre le gradient.
EXPORT(dense_backward)
void dense_backward(int n, int in, int out, const f32 *x, const f32 *w, const f32 *gy, f32 *gw, f32 *gb, f32 *gx) {
  sum_bias(n, out, gy, gb);
  if (n > SPARSE_MAX || !is_sparse(x, n * in)) matmul(in, n, out, x, 1, in, gy, out, 1, gw, out);
  else for (int i = 0; i < in; i++) {
    int count = 0;
    for (int b = 0; b < n; b++) { const f32 v = x[b * in + i]; if (v == 0) continue; values[count] = v; lines[count++] = gy + b * out; }
    add_lines(out, count, values, lines, gw + i * out);
  }
  if (!gx) return;
  clear(gx, n * in);
  matmul(n, out, in, gy, out, 1, w, 1, out, gx, in);
}

// ---------- Convolution ----------
enum { PATCH = 16384 };
static f32 patches[PATCH + 4] __attribute__((aligned(16))); // + 4 : la copie peut déborder un peu

typedef struct { int h, c, oh, f, k, s, before; } Shape;

// Recopie (back = 0) ou ajoute en retour (back = 1) les fenêtres des pixels de sortie
// [from, to[, comptés sur tout le batch.
static void im2col(const Shape *q, f32 *images, int from, int to, int back) {
  const int k = q->k, c = q->c, h = q->h, oh = q->oh, s = q->s, row = k * c;
  int b = from / (oh * oh), oy = from / oh % oh, ox = from % oh;
  f32 *p = patches;
  for (int o = from; o < to; o++) {
    const int top = oy * s - q->before, left = ox * s - q->before;
    const int first = MAX(0, -left) * c, last = MIN(k, h - left) * c, whole = first == 0 && last == row;
    f32 *cells = images + ((b * h + top) * h + left) * c;
    for (int ky = 0; ky < k; ky++, p += row, cells += h * c) {
      const int inside = top + ky >= 0 && top + ky < h;
      if (back) {
        if (!inside) continue;
        int i = first;
        for (; i + 4 <= last; i += 4) *(v4 *)(cells + i) += LOAD(p + i);
        for (; i < last; i++) cells[i] += p[i];
      } else if (inside && whole) { // cas courant : 4 nombres à la fois, le surplus sera écrasé
        for (int i = 0; i < row; i += 4) *(v4 *)(p + i) = LOAD(cells + i);
      } else {
        for (int i = 0; i < row; i += 4) *(v4 *)(p + i) = SPLAT(0);
        if (!inside) continue;
        int i = first;
        for (; i + 4 <= last; i += 4) *(v4 *)(p + i) = LOAD(cells + i);
        for (; i < last; i++) p[i] = cells[i];
      }
    }
    if (++ox == oh) { ox = 0; if (++oy == oh) { oy = 0; b++; } }
  }
}

EXPORT(conv_forward)
void conv_forward(int n, int h, int c, int oh, int f, int k, int s, int before,
                  const f32 *x, const f32 *w, const f32 *bias, f32 *y) {
  const Shape q = {h, c, oh, f, k, s, before};
  const int pixels = n * oh * oh, depth = k * k * c, chunk = PATCH / depth / 4 * 4;
  fill_bias(pixels, f, bias, y);
  if (k == 1 && s == 1) { matmul(pixels, c, f, x, c, 1, w, f, 1, y, f); return; }
  for (int from = 0; from < pixels; from += chunk) {
    const int to = MIN(pixels, from + chunk);
    im2col(&q, (f32 *)x, from, to, 0);
    matmul(to - from, depth, f, patches, depth, 1, w, f, 1, y + from * f, f);
  }
}

// gx peut être nul, comme pour une couche dense.
EXPORT(conv_backward)
void conv_backward(int n, int h, int c, int oh, int f, int k, int s, int before,
                   const f32 *x, const f32 *w, const f32 *gy, f32 *gw, f32 *gb, f32 *gx) {
  const Shape q = {h, c, oh, f, k, s, before};
  const int pixels = n * oh * oh, depth = k * k * c, chunk = PATCH / depth / 4 * 4;
  sum_bias(pixels, f, gy, gb);
  if (gx) clear(gx, n * h * h * c);
  if (k == 1 && s == 1) {
    matmul(c, pixels, f, x, 1, c, gy, f, 1, gw, f);
    if (!gx) return;
    matmul(pixels, f, c, gy, f, 1, w, 1, f, gx, c);
    return;
  }
  for (int from = 0; from < pixels; from += chunk) {
    const int to = MIN(pixels, from + chunk);
    im2col(&q, (f32 *)x, from, to, 0);
    matmul(depth, to - from, f, patches, 1, depth, gy + from * f, f, 1, gw, f);
    if (!gx) continue;
    clear(patches, (to - from) * depth);
    matmul(to - from, f, depth, gy + from * f, f, 1, w, 1, f, patches, depth);
    im2col(&q, gx, from, to, 1);
  }
}

// Un noyau par canal. gy nul : calcul direct.
EXPORT(depthwise)
void depthwise(int n, int h, int c, int oh, int k, int s, int before, f32 *x, f32 *w, f32 *y, const f32 *gy, f32 *gw, f32 *gx) {
  clear(gy ? gx : y, gy ? n * h * h * c : n * oh * oh * c);
  for (int b = 0; b < n; b++) for (int oy = 0; oy < oh; oy++) for (int ox = 0; ox < oh; ox++) {
    const int o = ((b * oh + oy) * oh + ox) * c;
    for (int ky = 0; ky < k; ky++) for (int kx = 0; kx < k; kx++) {
      const int iy = oy * s - before + ky, ix = ox * s - before + kx;
      if (iy < 0 || ix < 0 || iy >= h || ix >= h) continue;
      const int i = ((b * h + iy) * h + ix) * c, at = (ky * k + kx) * c;
      if (gy) for (int j = 0; j < c; j++) { const f32 g = gy[o + j]; gw[at + j] += x[i + j] * g; gx[i + j] += w[at + j] * g; }
      else for (int j = 0; j < c; j++) y[o + j] += x[i + j] * w[at + j];
    }
  }
}

// ---------- Activations ----------
// exp par polynôme (précision de l'ordre de 1e-7) : le compilateur sait la vectoriser.
static inline f32 fast_exp(f32 x) {
  x = MIN(88.f, MAX(-87.f, x));
  const f32 n = __builtin_floorf(x * 1.44269504f + 0.5f), r = x - n * 0.693359375f + n * 2.12194440e-4f;
  union { int i; f32 f; } power = {.i = ((int)n + 127) << 23};
  const f32 p = ((((1.9875691500e-4f * r + 1.3981999507e-3f) * r + 8.3334519073e-3f) * r + 4.1665795894e-2f) * r + 1.6666665459e-1f) * r + 5.0000001201e-1f;
  return (p * r * r + r + 1.f) * power.f;
}

enum { RELU, LEAKY, SIGMOID, TANH };
EXPORT(activate)
void activate(int kind, int total, const f32 *restrict x, f32 *restrict y) {
  if (kind == RELU) for (int i = 0; i < total; i++) y[i] = x[i] > 0 ? x[i] : 0;
  if (kind == LEAKY) for (int i = 0; i < total; i++) y[i] = x[i] > 0 ? x[i] : 0.1f * x[i];
  if (kind == SIGMOID) for (int i = 0; i < total; i++) y[i] = 1 / (1 + fast_exp(-x[i]));
  if (kind == TANH) for (int i = 0; i < total; i++) y[i] = 1 - 2 / (1 + fast_exp(2 * x[i]));
}
// La dérivée s'écrit à partir de y seul : x > 0 équivaut à y > 0 pour les deux premières.
EXPORT(activate_backward)
void activate_backward(int kind, int total, const f32 *restrict y, const f32 *restrict gy, f32 *restrict gx) {
  // Le gradient est lu dans tous les cas : sans condition, la boucle devient vectorielle.
  if (kind == RELU || kind == LEAKY) {
    const f32 slope = kind == LEAKY ? 0.1f : 0;
    for (int i = 0; i < total; i++) { const f32 g = gy[i]; gx[i] = y[i] > 0 ? g : slope * g; }
  }
  if (kind == SIGMOID) for (int i = 0; i < total; i++) gx[i] = gy[i] * y[i] * (1 - y[i]);
  if (kind == TANH) for (int i = 0; i < total; i++) gx[i] = gy[i] * (1 - y[i] * y[i]);
}

EXPORT(antirectifier)
void antirectifier(int cells, int c, const f32 *restrict x, f32 *restrict y) {
  for (int i = 0; i < cells; i++, x += c, y += 2 * c) {
    f32 mean = 0;
    for (int k = 0; k < c; k++) mean += x[k];
    mean /= c;
    for (int k = 0; k < c; k++) { const f32 v = x[k] - mean; y[k] = v > 0 ? v : 0; y[c + k] = v < 0 ? -v : 0; }
  }
}
EXPORT(antirectifier_backward)
void antirectifier_backward(int cells, int c, const f32 *restrict y, const f32 *restrict gy, f32 *restrict gx) {
  for (int i = 0; i < cells; i++, y += 2 * c, gy += 2 * c, gx += c) {
    f32 mean = 0;
    for (int k = 0; k < c; k++) { const f32 up = gy[k], down = gy[c + k]; gx[k] = (y[k] > 0 ? up : 0) - (y[c + k] > 0 ? down : 0); mean += gx[k]; }
    mean /= c;
    for (int k = 0; k < c; k++) gx[k] -= mean;
  }
}

// ---------- Réductions ----------
// Pour le maximum, le gradient va à la première des quatre cases qui l'atteint.
EXPORT(pooling)
void pooling(int n, int h, int c, int oh, int max, const f32 *restrict x, f32 *restrict y) {
  for (int b = 0; b < n; b++) for (int oy = 0; oy < oh; oy++) for (int ox = 0; ox < oh; ox++, y += c) {
    const f32 *p = x + ((b * h + oy * 2) * h + ox * 2) * c, *q = p + h * c;
    int k = 0;
    for (; k + 4 <= c; k += 4) {
      const v4 a0 = LOAD(p + k), a1 = LOAD(p + c + k), a2 = LOAD(q + k), a3 = LOAD(q + c + k);
      *(v4 *)(y + k) = max ? TOP(TOP(a0, a1), TOP(a2, a3)) : (a0 + a1 + a2 + a3) * SPLAT(0.25f);
    }
    for (; k < c; k++) y[k] = max ? MAX(MAX(p[k], p[c + k]), MAX(q[k], q[c + k])) : (p[k] + p[c + k] + q[k] + q[c + k]) * 0.25f;
  }
}
EXPORT(pooling_backward)
void pooling_backward(int n, int h, int c, int oh, int max, const f32 *restrict x, const f32 *restrict y, const f32 *restrict gy, f32 *restrict gx) {
  clear(gx, n * h * h * c);
  for (int b = 0; b < n; b++) for (int oy = 0; oy < oh; oy++) for (int ox = 0; ox < oh; ox++, y += c, gy += c) {
    const int at = ((b * h + oy * 2) * h + ox * 2) * c, spots[4] = {at, at + c, at + h * c, at + h * c + c};
    int k = 0;
    for (; k + 4 <= c; k += 4) {
      const v4 g = LOAD(gy + k), top = LOAD(y + k);
      i4 left = {-1, -1, -1, -1}; // canaux dont le maximum n'a pas encore été trouvé
      for (int i = 0; i < 4; i++) {
        const i4 hit = (i4)(LOAD(x + spots[i] + k) == top) & left;
        *(v4 *)(gx + spots[i] + k) = max ? (v4)((i4)g & hit) : g * SPLAT(0.25f);
        left &= ~hit;
      }
    }
    for (; k < c; k++) for (int i = 0; i < 4; i++) {
      if (!max) { gx[spots[i] + k] = gy[k] * 0.25f; continue; }
      if (x[spots[i] + k] == y[k]) { gx[spots[i] + k] = gy[k]; break; }
    }
  }
}

EXPORT(average_all)
void average_all(int n, int cells, int c, const f32 *restrict x, f32 *restrict y) {
  clear(y, n * c);
  for (int b = 0; b < n; b++, y += c) for (int i = 0; i < cells; i++, x += c) for (int k = 0; k < c; k++) y[k] += x[k] / cells;
}
EXPORT(average_all_backward)
void average_all_backward(int n, int cells, int c, const f32 *restrict gy, f32 *restrict gx) {
  for (int b = 0; b < n; b++, gy += c) for (int i = 0; i < cells; i++, gx += c) for (int k = 0; k < c; k++) gx[k] = gy[k] / cells;
}

// ---------- Normalisation par batch ----------
// tmp : 3 lignes de c nombres (moyenne, variance, échelle). z : entrée normalisée.
EXPORT(batch_norm)
void batch_norm(int cells, int c, int training, const f32 *restrict x, f32 *restrict y, f32 *restrict z,
                const f32 *gamma, const f32 *beta, f32 *mean, f32 *variance, f32 *restrict tmp) {
  f32 *m = tmp, *v = tmp + c, *scale = tmp + 2 * c;
  if (training) {
    clear(tmp, 2 * c);
    for (int i = 0; i < cells; i++) for (int k = 0; k < c; k++) m[k] += x[i * c + k] / cells;
    for (int i = 0; i < cells; i++) for (int k = 0; k < c; k++) { const f32 d = x[i * c + k] - m[k]; v[k] += d * d / cells; }
    for (int k = 0; k < c; k++) { mean[k] = 0.9f * mean[k] + 0.1f * m[k]; variance[k] = 0.9f * variance[k] + 0.1f * v[k]; }
  } else {
    for (int k = 0; k < c; k++) { m[k] = mean[k]; v[k] = variance[k]; }
  }
  for (int k = 0; k < c; k++) scale[k] = 1 / __builtin_sqrtf(v[k] + 1e-3f);
  for (int i = 0; i < cells; i++, x += c, y += c, z += c) for (int k = 0; k < c; k++) {
    z[k] = (x[k] - m[k]) * scale[k];
    y[k] = gamma[k] * z[k] + beta[k];
  }
}
EXPORT(batch_norm_backward)
void batch_norm_backward(int cells, int c, const f32 *restrict z, const f32 *restrict gy, f32 *restrict gx,
                         const f32 *gamma, f32 *ggamma, f32 *gbeta, f32 *restrict tmp) {
  f32 *sum = tmp, *sumz = tmp + c, *scale = tmp + 2 * c;
  clear(tmp, 2 * c);
  for (int i = 0; i < cells; i++) for (int k = 0; k < c; k++) { sum[k] += gy[i * c + k]; sumz[k] += gy[i * c + k] * z[i * c + k]; }
  for (int k = 0; k < c; k++) { gbeta[k] += sum[k]; ggamma[k] += sumz[k]; }
  for (int i = 0; i < cells; i++) for (int k = 0; k < c; k++) {
    const int p = i * c + k;
    gx[p] = gamma[k] * scale[k] * (gy[p] - sum[k] / cells - z[p] * sumz[k] / cells);
  }
}

// ---------- Mise à jour des poids ----------
// Dropout : quatre générateurs xorshift avancent ensemble.
EXPORT(dropout)
void dropout(int total, f32 keep, u32 seed, const f32 *restrict x, f32 *restrict mask, f32 *restrict y) {
  typedef u32 u4 __attribute__((vector_size(16)));
  u4 state = {seed | 1, seed * 747796405u + 1, seed * 2891336453u + 3, seed ^ 0x9e3779b9u};
  const u32 limit = (u32)(keep * 4294967040.f);
  for (int i = 0; i < total; i += 4) {
    state ^= state << 13; state ^= state >> 17; state ^= state << 5;
    for (int j = 0; j < 4 && i + j < total; j++) { mask[i + j] = state[j] < limit ? 1 / keep : 0; y[i + j] = x[i + j] * mask[i + j]; }
  }
}
EXPORT(multiply)
void multiply(int total, const f32 *restrict x, const f32 *restrict mask, f32 *restrict y) {
  for (int i = 0; i < total; i++) y[i] = x[i] * mask[i];
}
// Colle les mesures à la suite de ce que voit le réseau, et l'inverse pour le gradient.
EXPORT(join)
void join(int n, int seen, int extra, const f32 *restrict x, const f32 *restrict measures, f32 *restrict to) {
  for (int b = 0; b < n; b++) {
    for (int i = 0; i < seen; i++) *to++ = *x++;
    for (int i = 0; i < extra; i++) *to++ = *measures++;
  }
}
EXPORT(split)
void split(int n, int seen, int extra, const f32 *restrict g, f32 *restrict to) {
  for (int b = 0; b < n; b++, g += extra) for (int i = 0; i < seen; i++) *to++ = *g++;
}
EXPORT(sum_squares)
double sum_squares(int total, const f32 *g) {
  double sum = 0;
  for (int i = 0; i < total; i++) sum += (double)g[i] * g[i];
  return sum;
}

// optimizer : 0 Adam, 1 momentum, 2 SGD. fixm et fixv : correction du démarrage d'Adam.
EXPORT(update)
void update(int optimizer, int total, f32 *restrict w, f32 *restrict g, f32 *restrict m, f32 *restrict v,
            f32 rate, f32 decay, f32 scale, f32 fixm, f32 fixv, f32 eps) {
  const f32 step = rate / fixm, inverse = 1 / fixv;
  if (optimizer == 0) for (int i = 0; i < total; i++) {
    const f32 d = g[i] * scale + decay * w[i];
    m[i] = 0.9f * m[i] + 0.1f * d;
    v[i] = 0.999f * v[i] + 0.001f * d * d;
    w[i] -= step * m[i] / (__builtin_sqrtf(v[i] * inverse) + eps);
  }
  if (optimizer == 1) for (int i = 0; i < total; i++) { m[i] = 0.9f * m[i] + g[i] * scale + decay * w[i]; w[i] -= rate * m[i]; }
  if (optimizer == 2) for (int i = 0; i < total; i++) w[i] -= rate * (g[i] * scale + decay * w[i]);
  clear(g, total);
}
