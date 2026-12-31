/**
 * js/omr-engine.js (v2.0.0 — Pure JS + HTML5 Canvas 2D OMR Engine)
 * Thuần HTML5 Canvas 2D — không dùng thư viện ngoài (0 MB tải ngoài, khởi chạy tức thì 0.1s, chạy 100% Offline, không treo RAM điện thoại):
 * 1. Chuyển ảnh xám (Luminance) + Cân bằng sáng cục bộ Integral Image Adaptive Threshold (Bradley-Roth O(1)/pixel)
 * 2. Tìm 4 ô vuông đen định vị ở 4 góc ảnh bằng Connected-Component Labeling (iterative stack)
 * 3. Biến đổi phối cảnh Projective Homography (3x3 DLT + Gaussian Elimination) & Bilinear Warp về 1000 x 1414 px
 * 4. Tự kiểm tra xoay chiều (180° / 90°), đo fillRatio từng ô tròn, Debug Grid & xuất ảnh phiếu trả bài cá nhân
 */

import { generateBubbleCoordinates, getTemplate } from './templates.js';

export const WARPED_WIDTH = 1000;
export const WARPED_HEIGHT = 1414;
const MIN_TEMPLATE_MATCH = 0.48;
const REJECT_RETAKE_MSG = 'Chụp lại: thẳng hơn / gần hơn';

export const OMR_THRESHOLDS = {
  BLANK_MAX: 0.28,
  DOUBLE_DIFF_MAX: 0.12
};

export const ENGINE_INFO = {
  name: 'Pure JS Canvas 2D OMR',
  version: '2.1.0',
  requiresOpenCV: false
};

export function isOpenCVReady() {
  return true;
}

export function loadOpenCV(onProgress = () => {}) {
  onProgress({
    percent: 100,
    text: 'Bộ nhận diện phiếu trả lời — Sẵn sàng (Hoạt động ngoại tuyến)',
    status: 'ready'
  });
  return Promise.resolve(ENGINE_INFO);
}

export function retryLoadOpenCV(onProgress = () => {}) {
  return loadOpenCV(onProgress);
}

// ============================================================================
// 1. TIỆN ÍCH ẢNH THUẦN JS (GRAYSCALE, INTEGRAL IMAGE, ADAPTIVE THRESHOLD)
// ============================================================================

function rgbaToGray(rgba, width, height) {
  const len = width * height;
  const gray = new Uint8Array(len);
  for (let i = 0, p = 0; i < len; i++, p += 4) {
    gray[i] = (77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2]) >> 8;
  }
  return gray;
}

function buildIntegralImage(gray, width, height) {
  const stride = width + 1;
  const integral = new Int32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const gRow = y * width;
    const prevRow = y * stride;
    const curRow = (y + 1) * stride;
    for (let x = 0; x < width; x++) {
      rowSum += gray[gRow + x];
      integral[curRow + x + 1] = integral[prevRow + x + 1] + rowSum;
    }
  }
  return integral;
}

/**
 * Cân bằng sáng cục bộ bằng Integral Image (O(1) mỗi pixel).
 * Trả về mảng nhị phân Uint8Array: 1 = pixel tối (mực tô/ô đen), 0 = nền giấy trắng.
 */
export function adaptiveThresholdBinary(gray, width, height, radius = 16, ratio = 0.84, minDelta = 12, maxInkGray = 178) {
  const integral = buildIntegralImage(gray, width, height);
  const stride = width + 1;
  const bin = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const y0 = y - radius < 0 ? 0 : y - radius;
    const y1 = y + radius >= height ? height - 1 : y + radius;
    const iy0 = y0 * stride;
    const iy1 = (y1 + 1) * stride;
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius >= width ? width - 1 : x + radius;
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[iy1 + x1 + 1] -
        integral[iy0 + x1 + 1] -
        integral[iy1 + x0] +
        integral[iy0 + x0];

      const mean = sum / area;
      const g = gray[rowOff + x];
      if (g < maxInkGray && g < mean * ratio && mean - g >= minDelta) {
        bin[rowOff + x] = 1;
      }
    }
  }
  return bin;
}

// ============================================================================
// 2. TÌM 4 Ô VUÔNG ĐEN ĐỊNH VỊ Ở 4 GÓC BẰNG CONNECTED COMPONENTS
// ============================================================================

function orderQuadPoints(pts) {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  // Sắp theo chiều kim đồng hồ quanh tâm (ổn định ở mọi góc xoay, không bao giờ trùng đỉnh)
  const cw = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const pair0 = (dist(cw[0], cw[1]) + dist(cw[2], cw[3])) / 2;
  const pair1 = (dist(cw[1], cw[2]) + dist(cw[3], cw[0])) / 2;
  // Chọn cạnh ngắn làm cạnh trên (phiếu dọc) và xoay về hướng đầu phiếu nằm trên nhất
  const startCandidates = pair0 <= pair1 ? [0, 2] : [1, 3];
  const topY = (s) => (cw[s].y + cw[(s + 1) % 4].y) / 2;
  const start = topY(startCandidates[0]) <= topY(startCandidates[1]) ? startCandidates[0] : startCandidates[1];
  return [cw[start], cw[(start + 1) % 4], cw[(start + 2) % 4], cw[(start + 3) % 4]];
}

function quadArea(pts) {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

/**
 * Kiểm tra tứ giác 4 góc hợp lệ (lồi, góc không méo bất thường, tỉ lệ cạnh hợp lý, không quá nhỏ).
 */
function validateSheetQuad(quad, imgW, imgH, { minAreaFrac = 0.16, minSidePx = 0 } = {}) {
  if (!quad || quad.length !== 4) return { ok: false, reason: 'missing' };
  const imgArea = imgW * imgH;
  const qArea = quadArea(quad);
  if (qArea < imgArea * minAreaFrac) return { ok: false, reason: 'too_small' };

  // Kiểm tra lồi và góc trong tại cả 4 đỉnh (48°..132°)
  let sign = 0;
  let maxCos = 0;
  const edges = [];
  for (let i = 0; i < 4; i++) {
    const prev = quad[(i + 3) % 4];
    const curr = quad[i];
    const next = quad[(i + 1) % 4];
    const v1x = prev.x - curr.x, v1y = prev.y - curr.y;
    const v2x = next.x - curr.x, v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 10 || l2 < 10) return { ok: false, reason: 'too_small' };
    edges.push(l2);
    const cross = v1x * v2y - v1y * v2x;
    if (Math.abs(cross) < 1e-3) return { ok: false, reason: 'distorted' };
    const s = cross > 0 ? 1 : -1;
    if (sign && s !== sign) return { ok: false, reason: 'distorted' };
    sign = s;
    const cosA = Math.abs((v1x * v2x + v1y * v2y) / (l1 * l2));
    if (cosA > 0.67) return { ok: false, reason: 'distorted' };
    if (cosA > maxCos) maxCos = cosA;
  }

  const [eTop, eRight, eBot, eLeft] = edges;
  const minEdge = Math.min(eTop, eRight, eBot, eLeft);
  if (minSidePx > 0 && minEdge < minSidePx) return { ok: false, reason: 'too_small' };

  // Cạnh đối không chênh lệch quá mức (chặn trường hợp thiếu góc chọn nhầm ô trong ruột)
  if (Math.max(eTop, eBot) / Math.min(eTop, eBot) > 1.85) return { ok: false, reason: 'distorted' };
  if (Math.max(eLeft, eRight) / Math.min(eLeft, eRight) > 1.85) return { ok: false, reason: 'distorted' };

  const avgW = (eTop + eBot) / 2;
  const avgH = (eLeft + eRight) / 2;
  const ratio = Math.min(avgW, avgH) / Math.max(avgW, avgH);
  if (ratio < 0.42) return { ok: false, reason: 'distorted' };

  return { ok: true, area: qArea, maxCos };
}

/** Tìm các bộ 4 ô góc hợp lệ chịu xoay tới ±45° từ tập ứng viên ô đen trên giấy. */
function findRotatedQuads(blobs, w, h, maxResults = 6) {
  if (blobs.length < 4) return [];
  const poolSet = new Set();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const dx = Math.cos(a), dy = Math.sin(a);
    const sorted = [...blobs].sort((p, q) => (q.x * dx + q.y * dy) - (p.x * dx + p.y * dy));
    for (let i = 0; i < Math.min(2, sorted.length); i++) poolSet.add(sorted[i]);
  }
  const byArea = [...blobs].sort((a, b) => b.area - a.area);
  for (const b of byArea) {
    if (poolSet.size >= 16) break;
    poolSet.add(b);
  }
  const pool = [...poolSet];
  const n = pool.length;
  const ranked = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        for (let l = k + 1; l < n; l++) {
          const pts = [pool[i], pool[j], pool[k], pool[l]];
          const minA = Math.min(pts[0].area, pts[1].area, pts[2].area, pts[3].area);
          const maxA = Math.max(pts[0].area, pts[1].area, pts[2].area, pts[3].area);
          if (maxA > minA * 2.8) continue;
          const ordered = orderQuadPoints(pts);
          const v = validateSheetQuad(ordered, w, h, { minAreaFrac: 0.16 });
          if (!v.ok) continue;
          const rankScore = v.area * (1 - v.maxCos * 0.45);
          ranked.push({ quad: ordered, rankScore });
        }
      }
    }
  }
  ranked.sort((a, b) => b.rankScore - a.rankScore);
  return ranked.slice(0, maxResults).map((r) => r.quad);
}

/** Ô định vị thật: ô đen đặc được bao quanh bởi giấy sáng (loại hoa văn nền bàn). */
function isOnPaper(gray, w, h, c) {
  const at = (x, y) => gray[Math.max(0, Math.min(h - 1, Math.round(y))) * w + Math.max(0, Math.min(w - 1, Math.round(x)))];
  const core = Math.min(at(c.x, c.y), at(c.x - c.bw * 0.25, c.y), at(c.x + c.bw * 0.25, c.y));
  let bright = 0;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const k = 1.2 / Math.max(Math.abs(dx), Math.abs(dy)); // chu vi hình vuông lớn hơn ô
    const v = at(c.x + dx * k * c.bw * 0.68, c.y + dy * k * c.bh * 0.68);
    if (v > core + 30 && v > 80) bright++;
  }
  return bright >= 11;
}

/** Khung bao vùng giấy trắng lớn nhất (sáng và ít màu), hoặc null. */
function findPaperBox({ data, width: w, height: h }, minLight) {
  const step = 4;
  const sw = Math.floor(w / step);
  const sh = Math.floor(h / step);
  const white = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * step * w + x * step) * 4;
      const max = Math.max(data[i], data[i + 1], data[i + 2]);
      const min = Math.min(data[i], data[i + 1], data[i + 2]);
      if (max > minLight && max - min < max * 0.22) white[y * sw + x] = 1;
    }
  }
  let best = null;
  for (let s = 0; s < white.length; s++) {
    if (!white[s]) continue;
    const stack = [s];
    white[s] = 0;
    const box = { n: 0, x0: sw, y0: sh, x1: 0, y1: 0 };
    while (stack.length) {
      const i = stack.pop();
      const x = i % sw;
      const y = (i / sw) | 0;
      box.n++;
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
      for (const j of [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, i - sw, i + sw]) {
        if (j >= 0 && j < white.length && white[j]) { white[j] = 0; stack.push(j); }
      }
    }
    if (!best || box.n > best.n) best = box;
  }
  if (!best || best.n < white.length * 0.06) return null;
  const pad = 3;
  const x = Math.max(0, (best.x0 - pad) * step);
  const y = Math.max(0, (best.y0 - pad) * step);
  return { x, y, w: Math.min(w, (best.x1 + pad) * step) - x, h: Math.min(h, (best.y1 + pad) * step) - y };
}

function cropImageData(img, box) {
  const out = new Uint8ClampedArray(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const start = ((box.y + y) * img.width + box.x) * 4;
    out.set(img.data.subarray(start, start + box.w * 4), y * box.w * 4);
  }
  return { data: out, width: box.w, height: box.h };
}

/** Mọi bộ 4 góc khả dĩ: toàn ảnh và từng vùng giấy. Bước sau chọn bộ khớp mẫu phiếu nhất. */
/**
 * Xấp phiếu chồng nhau có ô đen của tờ bên dưới, chọn "ô gần góc ảnh nhất" dễ sai.
 * Thử mọi tổ hợp ô vuông và giữ những bộ làm vòng tròn của mẫu rơi đúng viền in.
 */
function matchCornersToTemplate(imageData, bubbles) {
  const { data, width: w, height: h } = imageData;
  const blobs = detectCornersInRegion(imageData, true).filter((c) => c.extent >= 0.44);
  if (blobs.length < 4) return [];
  const near = [[0, 0], [w, 0], [w, h], [0, h]].map(([tx, ty]) => blobs
    .filter((c) => Math.abs(c.x - tx) < w * 0.6 && Math.abs(c.y - ty) < h * 0.6)
    .sort((a, b) => Math.hypot(a.x - tx, a.y - ty) - Math.hypot(b.x - tx, b.y - ty))
    .slice(0, 8));

  const bin = adaptiveThresholdBinary(rgbaToGray(data, w, h), w, h, 12, 0.88, 10, 185);
  const hit = (x, y) => {
    const i = (y | 0) * w + (x | 0);
    return x >= 1 && y >= 1 && x < w - 1 && y < h - 1 && (bin[i] || bin[i - 1] || bin[i + 1] || bin[i - w] || bin[i + w]);
  };
  const step = Math.max(1, Math.floor(bubbles.length / 120));
  const points = [];
  for (let i = 0; i < bubbles.length; i += step) {
    const b = bubbles[i];
    for (let k = 0; k < 8; k++) {
      points.push([b.x + b.r * Math.cos((k * Math.PI) / 4), b.y + b.r * (WARPED_WIDTH / WARPED_HEIGHT) * Math.sin((k * Math.PI) / 4)]);
    }
  }
  const unit = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const found = [];
  for (const tl of near[0]) for (const tr of near[1]) for (const br of near[2]) for (const bl of near[3]) {
    const quad = [tl, tr, br, bl];
    if (new Set(quad).size < 4) continue;
    const areas = quad.map((c) => c.area);
    if (Math.max(...areas) > Math.min(...areas) * 2.6) continue;
    const orderedQuad = orderQuadPoints(quad);
    if (!validateSheetQuad(orderedQuad, w, h, { minAreaFrac: 0.16 }).ok) continue;
    const H = solveHomography(unit, orderedQuad);
    if (!H) continue;
    const m = Array.isArray(H[0]) ? H.flat() : H;
    let up = 0;
    let down = 0;
    for (const [u, v] of points) {
      for (const flip of [false, true]) {
        const a = flip ? 1 - u : u;
        const c = flip ? 1 - v : v;
        const z = m[6] * a + m[7] * c + (m[8] ?? 1);
        if (hit((m[0] * a + m[1] * c + m[2]) / z, (m[3] * a + m[4] * c + m[5]) / z)) {
          if (flip) down++;
          else up++;
        }
      }
    }
    const score = Math.max(up, down) / points.length;
    if (found.length < 3 || score > found[found.length - 1].score) {
      found.push({ quad: orderedQuad, score });
      found.sort((a, b) => b.score - a.score);
      found.length = Math.min(found.length, 3);
    }
  }
  return found.map((f) => f.quad.map((c) => ({ x: c.x, y: c.y })));
}

/** Phiếu khớp mẫu có sẵn khác hơn hẳn mẫu đang chọn thì báo, tránh chấm sai cả xấp. */
function findBetterTemplate(best, template) {
  const builtIn = ['bgd_3_phan', 'thpt_2025_3_phan', 'qm_2025_a4'];
  if (!builtIn.includes(template.id) || best.score > 0.92) return null;
  const { canvas } = best;
  const bin = best.bin || (() => {
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    return adaptiveThresholdBinary(rgbaToGray(data.data, canvas.width, canvas.height), canvas.width, canvas.height, 20, 0.85, 14, 175);
  })();
  let bestOther = null;
  for (const otherId of builtIn) {
    if (otherId === template.id) continue;
    const { bubbles } = generateBubbleCoordinates(getTemplate(otherId));
    const score = Math.max(
      snapBlocks(bin, canvas.width, canvas.height, bubbles, false).score,
      snapBlocks(bin, canvas.width, canvas.height, bubbles, true).score
    );
    if (!bestOther || score > bestOther.score) bestOther = { id: otherId, score };
  }
  return bestOther && bestOther.score > best.score + 0.08 ? bestOther.id : null;
}

function findCornerCandidates(imageData) {
  const list = [];
  const direct = detectCornersInRegion(imageData);
  if (direct) list.push(direct);
  const allBlobs = detectCornersInRegion(imageData, true);
  for (const rq of findRotatedQuads(allBlobs, imageData.width, imageData.height, 6)) {
    list.push(rq);
  }
  for (const minLight of [180, 150, 115, 85]) {
    const box = findPaperBox(imageData, minLight);
    if (!box) continue;
    const found = detectCornersInRegion(cropImageData(imageData, box));
    if (found) list.push(found.map((p) => ({ ...p, x: p.x + box.x, y: p.y + box.y })));
  }
  // Bỏ các bộ góc gần trùng nhau để không phải nắn và chấm điểm lặp lại
  const near = Math.max(imageData.width, imageData.height) * 0.006;
  return list.filter((set, i) => !list.slice(0, i).some((prev) =>
    prev.every((p, k) => Math.hypot(p.x - set[k].x, p.y - set[k].y) <= near)));
}

/** Khớp đường thẳng v = m*u + c, bỏ qua các điểm lạc (góc đứt, chữ dính vào khung). */
function fitLine(points) {
  points.sort((a, b) => a[0] - b[0]);
  const n = points.length;
  let best = [];
  for (let k = 0; k < 120; k++) {
    const [u1, v1] = points[(k * 37) % n];
    const [u2, v2] = points[(k * 37 + (n >> 1) + (k % 17)) % n];
    if (Math.abs(u2 - u1) < n * 0.2) continue;
    const m = (v2 - v1) / (u2 - u1);
    if (Math.abs(m) > 0.35) continue;
    const inliers = points.filter(([u, v]) => Math.abs(v - v1 - m * (u - u1)) <= 2.5);
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 2) best = points;
  const mu = best.reduce((s, p) => s + p[0], 0) / best.length;
  const mv = best.reduce((s, p) => s + p[1], 0) / best.length;
  const den = best.reduce((s, p) => s + (p[0] - mu) ** 2, 0) || 1;
  const m = best.reduce((s, p) => s + (p[0] - mu) * (p[1] - mv), 0) / den;
  return { m, c: mv - m * mu };
}

/**
 * Phiếu không có ô định vị: tìm 2 khung bảng lớn (trên, dưới) rồi suy ra 4 góc tờ giấy.
 * Trả về các bộ góc [TL, TR, BR, BL] theo pixel ảnh (cả chiều xuôi và ngược).
 */
export function findTableQuads({ data, width: w, height: h }, tableCorners) {
  const ink = adaptiveThresholdBinary(rgbaToGray(data, w, h), w, h, 10, 0.93, 7, 225);
  // Nở 1px để đường kẻ mảnh, mờ không bị đứt đoạn
  const bin = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!ink[i]) continue;
      for (let dy = -w; dy <= w; dy += w) bin[i + dy - 1] = bin[i + dy] = bin[i + dy + 1] = 1;
    }
  }
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const tables = [];
  for (let s = 0; s < w * h; s++) {
    if (!bin[s] || seen[s]) continue;
    let sp = 0;
    stack[sp++] = s;
    seen[s] = 1;
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    // Mép ngoài theo từng cột và từng hàng, dùng để khớp 4 cạnh của bảng
    const top = new Map();
    const bottom = new Map();
    const left = new Map();
    const right = new Map();
    while (sp) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i / w) | 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (!top.has(x) || y < top.get(x)) top.set(x, y);
      if (!bottom.has(x) || y > bottom.get(x)) bottom.set(x, y);
      if (!left.has(y) || x < left.get(y)) left.set(y, x);
      if (!right.has(y) || x > right.get(y)) right.set(y, x);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (bin[n] && !seen[n]) { seen[n] = 1; stack[sp++] = n; }
        }
      }
    }
    if (x1 - x0 <= w * 0.4 || y1 - y0 <= h * 0.07 || x1 - x0 >= w * 0.98) continue;
    const t = fitLine([...top]);
    const b = fitLine([...bottom]);
    const l = fitLine([...left]);
    const r = fitLine([...right]);
    // Cạnh ngang: y = m*x + c; cạnh dọc: x = m*y + c
    const cross = (hz, vt) => {
      const x = (vt.m * hz.c + vt.c) / (1 - vt.m * hz.m);
      return { x, y: hz.m * x + hz.c };
    };
    tables.push({ ext: [cross(t, l), cross(t, r), cross(b, r), cross(b, l)], y: (y0 + y1) / 2, size: (x1 - x0) * (y1 - y0) });
  }
  tables.sort((a, b) => b.size - a.size);
  const top4 = tables.slice(0, 4).sort((a, b) => a.y - b.y);
  const quads = [];
  for (let i = 0; i < top4.length; i++) {
    for (let j = i + 1; j < top4.length; j++) {
      const found = [top4[i].ext[0], top4[i].ext[1], top4[j].ext[2], top4[j].ext[3]];
      for (const order of [found, [found[2], found[3], found[0], found[1]]]) {
        const H = solveHomography(tableCorners.map(([x, y]) => ({ x, y })), order);
        if (!H) continue;
        const m = Array.isArray(H[0]) ? H.flat() : H;
        quads.push([[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
          const z = m[6] * u + m[7] * v + (m[8] ?? 1);
          return { x: (m[0] * u + m[1] * v + m[2]) / z, y: (m[3] * u + m[4] * v + m[5]) / z };
        }));
      }
    }
  }
  return quads;
}

export function detectFiducialCornersFromImageData(imageData) {
  return findCornerCandidates(imageData)[0] || null;
}

/** Nối khe trắng hẹp (<= maxGap px) theo chiều ngang để gộp các ô định vị tách đôi (kiểu || trên phiếu QM 2025 - A4). */
function bridgeHorizontalGaps(bin, w, h, maxGap) {
  if (maxGap <= 0) return bin;
  const out = new Uint8Array(bin);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let lastDark = -1;
    for (let x = 0; x < w; x++) {
      if (bin[row + x]) {
        if (lastDark >= 0 && x - lastDark > 1 && x - lastDark - 1 <= maxGap) {
          for (let k = lastDark + 1; k < x; k++) out[row + k] = 1;
        }
        lastDark = x;
      }
    }
  }
  return out;
}

function detectCornersInRegion(imageData, blobsOnly = false) {
  const { data, width: w, height: h } = imageData;
  const imgArea = w * h;
  const gray = rgbaToGray(data, w, h);
  const radius = Math.max(8, Math.round(Math.min(w, h) * 0.028));
  const bin = bridgeHorizontalGaps(adaptiveThresholdBinary(gray, w, h, radius, 0.80, 16, 155), w, h, Math.max(2, Math.round(Math.min(w, h) * 0.006)));

  const visited = new Uint8Array(imgArea);
  const stack = new Int32Array(imgArea);
  const candidates = [];

  const minArea = Math.max(18, imgArea * 0.00010);
  const maxArea = imgArea * 0.018;
  const maxDim = Math.min(w, h) * 0.14;

  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const startIdx = rowOff + x;
      if (!bin[startIdx] || visited[startIdx]) continue;

      let sp = 0;
      stack[sp++] = startIdx;
      visited[startIdx] = 1;

      let area = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      let overflow = false;

      while (sp > 0) {
        const idx = stack[--sp];
        const py = (idx / w) | 0;
        const px = idx - py * w;
        area++;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        if (area > maxArea) {
          overflow = true;
        }

        // 4-connected neighbors
        if (px + 1 < w) {
          const n = idx + 1;
          if (bin[n] && !visited[n]) {
            visited[n] = 1;
            if (sp < stack.length) stack[sp++] = n;
          }
        }
        if (px > 0) {
          const n = idx - 1;
          if (bin[n] && !visited[n]) {
            visited[n] = 1;
            if (sp < stack.length) stack[sp++] = n;
          }
        }
        if (py + 1 < h) {
          const n = idx + w;
          if (bin[n] && !visited[n]) {
            visited[n] = 1;
            if (sp < stack.length) stack[sp++] = n;
          }
        }
        if (py > 0) {
          const n = idx - w;
          if (bin[n] && !visited[n]) {
            visited[n] = 1;
            if (sp < stack.length) stack[sp++] = n;
          }
        }
      }

      if (overflow || area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw > maxDim || bh > maxDim) continue;

      const aspect = bw / bh;
      const extent = area / (bw * bh);
      if (aspect >= 0.55 && aspect <= 1.75 && extent >= 0.42) {
        candidates.push({
          x: sumX / area,
          y: sumY / area,
          area,
          bw,
          bh,
          extent
        });
      }
    }
  }

  // Ưu tiên ứng viên nằm trên giấy; chỉ dùng tất cả khi không đủ 4
  const onPaper = candidates.filter((c) => c.extent >= 0.44 && isOnPaper(gray, w, h, c));
  if (onPaper.length >= 4) candidates.splice(0, candidates.length, ...onPaper);

  if (blobsOnly) return candidates;
  if (candidates.length < 4) return null;

  const targets = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h }
  ];

  // Ưu tiên các ô nằm gần 4 góc ngoài cùng (trong 42% vùng mỗi góc)
  const corners = [];
  const used = new Set();

  for (const t of targets) {
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      if (used.has(i)) continue;
      const c = candidates[i];
      const dx = (c.x - t.x) / w;
      const dy = (c.y - t.y) / h;
      if (Math.abs(dx) > 0.45 || Math.abs(dy) > 0.45) continue;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestScore) {
        bestScore = distSq;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) return null;
    used.add(bestIdx);
    corners.push(candidates[bestIdx]);
  }

  const ordered = orderQuadPoints(corners);
  if (!validateSheetQuad(ordered, w, h, { minAreaFrac: 0.16 }).ok) return null;

  return ordered;
}

/**
 * Phiên bản nhận diện từng góc độc lập cho Live AR Overlay trên Camera:
 * Trả về { found, foundCount, corners, partialCorners: [TL, TR, BR, BL] } (null nếu góc bị thiếu sáng/khuất)
 */
export function detectFiducialCornersPartial(imageData) {
  const { data, width: w, height: h } = imageData;
  const imgArea = w * h;
  const gray = rgbaToGray(data, w, h);
  const radius = Math.max(8, Math.round(Math.min(w, h) * 0.028));
  const bin = bridgeHorizontalGaps(adaptiveThresholdBinary(gray, w, h, radius, 0.80, 16, 155), w, h, Math.max(2, Math.round(Math.min(w, h) * 0.006)));

  const visited = new Uint8Array(imgArea);
  const stack = new Int32Array(imgArea);
  const candidates = [];

  const minArea = Math.max(16, imgArea * 0.00010);
  const maxArea = imgArea * 0.018;
  const maxDim = Math.min(w, h) * 0.14;

  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const startIdx = rowOff + x;
      if (!bin[startIdx] || visited[startIdx]) continue;

      let sp = 0;
      stack[sp++] = startIdx;
      visited[startIdx] = 1;

      let area = 0, minX = x, maxX = x, minY = y, maxY = y, sumX = 0, sumY = 0;
      let overflow = false;

      while (sp > 0) {
        const idx = stack[--sp];
        const py = (idx / w) | 0;
        const px = idx - py * w;
        area++;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        if (area > maxArea) overflow = true;

        if (px + 1 < w && bin[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; if (sp < stack.length) stack[sp++] = idx + 1; }
        if (px > 0 && bin[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; if (sp < stack.length) stack[sp++] = idx - 1; }
        if (py + 1 < h && bin[idx + w] && !visited[idx + w]) { visited[idx + w] = 1; if (sp < stack.length) stack[sp++] = idx + w; }
        if (py > 0 && bin[idx - w] && !visited[idx - w]) { visited[idx - w] = 1; if (sp < stack.length) stack[sp++] = idx - w; }
      }

      if (overflow || area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw > maxDim || bh > maxDim) continue;
      const aspect = bw / bh;
      const extent = area / (bw * bh);
      if (aspect >= 0.55 && aspect <= 1.75 && extent >= 0.42) {
        candidates.push({ x: sumX / area, y: sumY / area, bw, bh, area });
      }
    }
  }

  const onPaper = candidates.filter((c) => c.area / (c.bw * c.bh) >= 0.44 && isOnPaper(gray, w, h, c));
  if (onPaper.length >= 4) candidates.splice(0, candidates.length, ...onPaper);

  const targets = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h }
  ];

  const partial = [null, null, null, null];
  const used = new Set();
  let foundCount = 0;

  for (let q = 0; q < 4; q++) {
    const t = targets[q];
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < candidates.length; i++) {
      if (used.has(i)) continue;
      const c = candidates[i];
      const dx = (c.x - t.x) / w;
      const dy = (c.y - t.y) / h;
      if (Math.abs(dx) > 0.45 || Math.abs(dy) > 0.45) continue;
      const distSq = dx * dx + dy * dy;
      if (distSq < bestScore) {
        bestScore = distSq;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      used.add(bestIdx);
      const c = candidates[bestIdx];
      partial[q] = { x: c.x / w, y: c.y / h, bw: c.bw / w, bh: c.bh / h };
      foundCount++;
    }
  }

  let found = false;
  let corners = null;
  if (foundCount === 4) {
    const pxPts = orderQuadPoints(partial.map((p) => ({ x: p.x * w, y: p.y * h })));
    if (validateSheetQuad(pxPts, w, h, { minAreaFrac: 0.20 }).ok) {
      found = true;
      corners = pxPts.map((p) => ({ x: p.x / w, y: p.y / h }));
    }
  }
  if (!found && candidates.length >= 4) {
    const rotBest = findRotatedQuads(candidates, w, h, 1)[0];
    if (rotBest && validateSheetQuad(rotBest, w, h, { minAreaFrac: 0.20 }).ok) {
      found = true;
      foundCount = 4;
      corners = rotBest.map((p) => ({ x: p.x / w, y: p.y / h }));
      for (let i = 0; i < 4; i++) {
        partial[i] = { x: rotBest[i].x / w, y: rotBest[i].y / h, bw: rotBest[i].bw / w, bh: rotBest[i].bh / h };
      }
    }
  }

  return { found, foundCount, corners, partialCorners: partial };
}

// ============================================================================
// 3. BIẾN ĐỔI PHỐI CẢNH PROJECTIVE HOMOGRAPHY (3x3) & BILINEAR WARP
// ============================================================================

/**
 * Giải ma trận Homography 3x3 ánh xạ từ 4 điểm nguồn srcPts -> 4 điểm đích dstPts
 * bằng khử Gauss có chọn phần tử trụ (Gaussian Elimination with partial pivoting).
 */
export function solveHomography(srcPts, dstPts) {
  const A = Array.from({ length: 8 }, () => new Float64Array(9));

  for (let i = 0; i < 4; i++) {
    const sx = srcPts[i].x;
    const sy = srcPts[i].y;
    const dx = dstPts[i].x;
    const dy = dstPts[i].y;

    const r1 = A[i * 2];
    r1[0] = sx; r1[1] = sy; r1[2] = 1;
    r1[3] = 0;  r1[4] = 0;  r1[5] = 0;
    r1[6] = -dx * sx; r1[7] = -dx * sy; r1[8] = dx;

    const r2 = A[i * 2 + 1];
    r2[0] = 0;  r2[1] = 0;  r2[2] = 0;
    r2[3] = sx; r2[4] = sy; r2[5] = 1;
    r2[6] = -dy * sx; r2[7] = -dy * sy; r2[8] = dy;
  }

  for (let col = 0; col < 8; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let r = col + 1; r < 8; r++) {
      const v = Math.abs(A[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = A[col];
      A[col] = A[pivotRow];
      A[pivotRow] = tmp;
    }

    const pivot = A[col][col];
    for (let c = col; c <= 8; c++) A[col][c] /= pivot;

    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= 8; c++) {
        A[r][c] -= factor * A[col][c];
      }
    }
  }

  return new Float64Array([
    A[0][8], A[1][8], A[2][8],
    A[3][8], A[4][8], A[5][8],
    A[6][8], A[7][8], 1.0
  ]);
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44;
const RING_COS = Float32Array.from({ length: 16 }, (_, i) => Math.cos((i * Math.PI) / 8));
const RING_SIN = Float32Array.from({ length: 16 }, (_, i) => Math.sin((i * Math.PI) / 8));

function warpPerspectiveCanvas(srcImageData, srcCorners, dstW = WARPED_WIDTH, dstH = WARPED_HEIGHT) {
  const dstCorners = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 }
  ];

  // Ánh xạ ngược từ tọa độ đích (dst) -> tọa độ nguồn (src) để lấy mẫu Bilinear không bị lỗ pixel
  const H = solveHomography(dstCorners, srcCorners);
  const outCanvas = document.createElement('canvas');
  outCanvas.width = dstW;
  outCanvas.height = dstH;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });

  if (!H) {
    // Fallback vẽ kéo giãn nếu ma trận suy biến
    const tmp = document.createElement('canvas');
    tmp.width = srcImageData.width;
    tmp.height = srcImageData.height;
    tmp.getContext('2d').putImageData(srcImageData, 0, 0);
    outCtx.drawImage(tmp, 0, 0, dstW, dstH);
    return outCanvas;
  }

  const outData = outCtx.createImageData(dstW, dstH);
  const dst = outData.data;
  const src = srcImageData.data;
  const sw = srcImageData.width;
  const sh = srcImageData.height;
  const rowStride = sw << 2;
  const maxSx = sw - 2;
  const maxSy = sh - 2;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  let nxRow = h2;
  let nyRow = h5;
  let nwRow = h8;

  if (IS_LITTLE_ENDIAN) {
    const dst32 = new Uint32Array(dst.buffer);
    const white32 = -1;
    for (let y = 0, di = 0; y < dstH; y++) {
      let nx = nxRow;
      let ny = nyRow;
      let nw = nwRow;
      nxRow += h1;
      nyRow += h4;
      nwRow += h7;

      for (let x = 0; x < dstW; x++, di++) {
        const invW = 1 / nw;
        const sx = nx * invW;
        const sy = ny * invW;
        nx += h0;
        ny += h3;
        nw += h6;

        if (sx < 0 || sy < 0 || sx > maxSx || sy > maxSy) {
          dst32[di] = white32;
          continue;
        }

        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;

        const p00 = y0 * rowStride + (x0 << 2);
        const p01 = p00 + rowStride;

        const r00 = src[p00];
        const r0 = r00 + (src[p00 + 4] - r00) * fx;
        const r01 = src[p01];
        const r1 = r01 + (src[p01 + 4] - r01) * fx;
        const r = (r0 + (r1 - r0) * fy) | 0;

        const g00 = src[p00 + 1];
        const g0 = g00 + (src[p00 + 5] - g00) * fx;
        const g01 = src[p01 + 1];
        const g1 = g01 + (src[p01 + 5] - g01) * fx;
        const g = (g0 + (g1 - g0) * fy) | 0;

        const b00 = src[p00 + 2];
        const b0 = b00 + (src[p00 + 6] - b00) * fx;
        const b01 = src[p01 + 2];
        const b1 = b01 + (src[p01 + 6] - b01) * fx;
        const b = (b0 + (b1 - b0) * fy) | 0;

        dst32[di] = -16777216 | (b << 16) | (g << 8) | r;
      }
    }
  } else {
    for (let y = 0, dIdx = 0; y < dstH; y++) {
      let nx = nxRow;
      let ny = nyRow;
      let nw = nwRow;
      nxRow += h1;
      nyRow += h4;
      nwRow += h7;

      for (let x = 0; x < dstW; x++, dIdx += 4) {
        const invW = 1 / nw;
        const sx = nx * invW;
        const sy = ny * invW;
        nx += h0;
        ny += h3;
        nw += h6;

        if (sx < 0 || sy < 0 || sx > maxSx || sy > maxSy) {
          dst[dIdx] = 255;
          dst[dIdx + 1] = 255;
          dst[dIdx + 2] = 255;
          dst[dIdx + 3] = 255;
          continue;
        }

        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;

        const p00 = y0 * rowStride + (x0 << 2);
        const p01 = p00 + rowStride;

        const r00 = src[p00];
        const r0 = r00 + (src[p00 + 4] - r00) * fx;
        const r01 = src[p01];
        const r1 = r01 + (src[p01 + 4] - r01) * fx;
        dst[dIdx] = (r0 + (r1 - r0) * fy) | 0;

        const g00 = src[p00 + 1];
        const g0 = g00 + (src[p00 + 5] - g00) * fx;
        const g01 = src[p01 + 1];
        const g1 = g01 + (src[p01 + 5] - g01) * fx;
        dst[dIdx + 1] = (g0 + (g1 - g0) * fy) | 0;

        const b00 = src[p00 + 2];
        const b0 = b00 + (src[p00 + 6] - b00) * fx;
        const b01 = src[p01 + 2];
        const b1 = b01 + (src[p01 + 6] - b01) * fx;
        dst[dIdx + 2] = (b0 + (b1 - b0) * fy) | 0;
        dst[dIdx + 3] = 255;
      }
    }
  }

  outCtx.putImageData(outData, 0, 0);
  return outCanvas;
}

function rotateCanvas180(srcCanvas) {
  const out = document.createElement('canvas');
  out.width = srcCanvas.width;
  out.height = srcCanvas.height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.translate(out.width, out.height);
  ctx.rotate(Math.PI);
  ctx.drawImage(srcCanvas, 0, 0);
  return out;
}

function computeRegionDarkness(bin, w, h, x0Norm, y0Norm, x1Norm, y1Norm) {
  const x0 = Math.max(0, Math.floor(x0Norm * w));
  const y0 = Math.max(0, Math.floor(y0Norm * h));
  const x1 = Math.min(w - 1, Math.ceil(x1Norm * w));
  const y1 = Math.min(h - 1, Math.ceil(y1Norm * h));
  let dark = 0;
  let total = 0;
  for (let y = y0; y <= y1; y += 2) {
    const row = y * w;
    for (let x = x0; x <= x1; x += 2) {
      if (bin[row + x]) dark++;
      total++;
    }
  }
  return total > 0 ? dark / total : 0;
}

/** Tỷ lệ điểm trên viền các ô tròn của mẫu có nét mực (flip = thử xoay 180°). */
function ringMatchScore(bin, w, h, bubbles, flip, tol = 2) {
  let hit = 0;
  let total = 0;
  for (const b of bubbles) {
    for (let i = 0; i < 16; i++) {
      const a = (i * Math.PI) / 8;
      total++;
      for (let d = -tol; d <= tol; d++) {
        const r = b.r * w + d;
        let x = Math.round(b.x * w + r * Math.cos(a));
        let y = Math.round(b.y * h + r * Math.sin(a));
        if (flip) { x = w - 1 - x; y = h - 1 - y; }
        if (x >= 0 && x < w && y >= 0 && y < h && bin[y * w + x]) { hit++; break; }
      }
    }
  }
  return total ? hit / total : 0;
}

/** Dịch từng khối ô tròn (±15px) cho khớp viền in thật, bù giấy cong và méo ống kính. */
const RING_OFFSETS = new Int8Array([-1, 0, 1, -2, 2]);
const COARSE_GRID_CACHE = new Map();
function getCoarseShifts(reach, step = 3) {
  const key = `${reach}_${step}`;
  let arr = COARSE_GRID_CACHE.get(key);
  if (arr) return arr;
  const pts = [];
  for (let dy = -reach; dy <= reach; dy += step) {
    for (let dx = -reach; dx <= reach; dx += step) {
      if (dx === 0 && dy === 0) continue;
      pts.push([dx, dy, dx * dx + dy * dy]);
    }
  }
  pts.sort((a, b) => a[2] - b[2]);
  arr = new Int16Array(pts.length * 2);
  for (let i = 0; i < pts.length; i++) {
    arr[i * 2] = pts[i][0];
    arr[i * 2 + 1] = pts[i][1];
  }
  COARSE_GRID_CACHE.set(key, arr);
  return arr;
}

function snapBlocks(bin, w, h, bubbles, flip = false) {
  const blocks = new Map();
  for (const b of bubbles) {
    const q = Number(b.question);
    const key = b.section === 'part1' ? `p1_${Math.floor((q - 1) / 10)}`
      : b.section === 'part2' ? `p2_${Math.floor((q - 1) / 2)}`
      : b.section === 'part3' ? `p3_${q}` : b.section;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(b);
  }
  const snapped = [];
  let total = 0;
  for (const list of blocks.values()) {
    // Tính sẵn các điểm trên viền một lần (áp dụng flip sẵn), dùng mảng định kiểu
    const rays = list.length * 16;
    const n = rays * 5;
    const xs = new Int32Array(n);
    const ys = new Int32Array(n);
    const reach = list[0].section.startsWith('part') ? 15 : 10;
    const maxShift = reach + 2;
    let minX = w, maxX = -1, minY = h, maxY = -1;
    let ptr = 0;
    for (let bi = 0; bi < list.length; bi++) {
      const b = list[bi];
      const cx = b.x * w;
      const cy = b.y * h;
      const br = b.r * w;
      for (let i = 0; i < 16; i++) {
        const ca = RING_COS[i];
        const sa = RING_SIN[i];
        for (let m = 0; m < 5; m++) {
          const r = br + RING_OFFSETS[m];
          let px = Math.round(cx + r * ca);
          let py = Math.round(cy + r * sa);
          if (flip) { px = w - 1 - px; py = h - 1 - py; }
          xs[ptr] = px;
          ys[ptr] = py;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
          ptr++;
        }
      }
    }

    const allInside = minX >= maxShift && maxX < w - maxShift && minY >= maxShift && maxY < h - maxShift;
    let baseIdx = null;
    if (allInside) {
      baseIdx = new Int32Array(n);
      for (let k = 0; k < n; k++) baseIdx[k] = ys[k] * w + xs[k];
    }

    const invRays = 1 / rays;
    const evalShift = (dx, dy, minRank) => {
      const penalty = 0.001 * Math.hypot(dx, dy);
      const minNeeded = (minRank + penalty) * rays;
      const sdx = flip ? -dx : dx;
      const sdy = flip ? -dy : dy;
      let hit1 = 0;
      let hit2 = 0;
      let rem = rays;

      if (allInside) {
        const off = sdy * w + sdx;
        for (let k = 0; k < n; k += 5) {
          if (bin[baseIdx[k] + off] || bin[baseIdx[k + 1] + off] || bin[baseIdx[k + 2] + off]) {
            hit1++;
            hit2++;
          } else if (bin[baseIdx[k + 3] + off] || bin[baseIdx[k + 4] + off]) {
            hit2++;
          }
          rem--;
          if (hit1 + hit2 + (rem << 1) <= minNeeded) return null;
        }
      } else {
        for (let k = 0; k < n; k += 5) {
          for (let m = 0; m < 5; m++) {
            const x = xs[k + m] + sdx;
            const y = ys[k + m] + sdy;
            if (x >= 0 && x < w && y >= 0 && y < h && bin[y * w + x]) {
              hit2++;
              if (m < 3) hit1++;
              break;
            }
          }
          rem--;
          if (hit1 + hit2 + (rem << 1) <= minNeeded) return null;
        }
      }
      const rank = (hit1 + hit2) * invRays - penalty;
      return { rank, hit1, hit2, dx, dy };
    };

    // Kiểm tra tâm (0, 0) trước; nếu đã khớp rất rõ thì bỏ qua lưới dò thô
    let best = evalShift(0, 0, -1) || { rank: -1, hit1: 0, hit2: 0, dx: 0, dy: 0 };
    const isClearMatch = (c) => c.hit1 * invRays >= 0.90 && c.hit2 * invRays >= 0.95;

    // Bước 1: dò thô bước 3px từ gần ra xa, dừng sớm khi đã khớp rõ
    if (!isClearMatch(best)) {
      const coarse = getCoarseShifts(reach, 3);
      for (let i = 0; i < coarse.length; i += 2) {
        const cur = evalShift(coarse[i], coarse[i + 1], best.rank);
        if (cur && cur.rank > best.rank) {
          best = cur;
          if (isClearMatch(best)) break;
        }
      }
    }

    // Bước 2: tinh chỉnh mịn từng 1px quanh vị trí tốt nhất để khóa tâm ô tròn chính xác
    const baseDx = best.dx;
    const baseDy = best.dy;
    for (let dy = baseDy - 2; dy <= baseDy + 2; dy++) {
      for (let dx = baseDx - 2; dx <= baseDx + 2; dx++) {
        if (dx === baseDx && dy === baseDy) continue;
        const cur = evalShift(dx, dy, best.rank);
        if (cur && cur.rank > best.rank) best = cur;
      }
    }
    total += (best.hit2 * invRays) * list.length;
    for (const b of list) snapped.push({ ...b, x: b.x + best.dx / w, y: b.y + best.dy / h });
  }
  return { bubbles: snapped, score: snapped.length ? total / snapped.length : 0 };
}

function autoOrientWarpedCanvas(warpedCanvas, template, calibrationOverride = null, precomputed = null) {
  const bin = precomputed?.bin || (() => {
    const ctx = warpedCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, warpedCanvas.width, warpedCanvas.height);
    const gray = rgbaToGray(imgData.data, warpedCanvas.width, warpedCanvas.height);
    return adaptiveThresholdBinary(gray, warpedCanvas.width, warpedCanvas.height, 20, 0.85, 14, 175);
  })();

  // Ưu tiên so khớp vị trí ô tròn của đúng mẫu phiếu theo cả 2 chiều
  let upright = precomputed?.uprightScore;
  let flipped = precomputed?.flippedScore;
  if (upright == null || flipped == null) {
    const { bubbles } = generateBubbleCoordinates(template, calibrationOverride);
    upright = snapBlocks(bin, warpedCanvas.width, warpedCanvas.height, bubbles, false).score;
    flipped = snapBlocks(bin, warpedCanvas.width, warpedCanvas.height, bubbles, true).score;
  }
  if (flipped > upright + 0.05) {
    return { canvas: rotateCanvas180(warpedCanvas), rotationApplied: 180 };
  }
  if (upright > flipped + 0.05) {
    return { canvas: warpedCanvas, rotationApplied: 0 };
  }

  // Không phân biệt được (mẫu đối xứng) -> đoán theo mật độ mực
  // Vùng SBD + Mã đề thường nằm ở góc trên-phải (x: 0.62..0.95, y: 0.06..0.32)
  // Nếu ảnh chụp ngược 180°, vùng mật độ ô lưới dày sẽ rơi vào góc dưới-trái (x: 0.05..0.38, y: 0.68..0.94)
  const topRightDensity = computeRegionDarkness(bin, warpedCanvas.width, warpedCanvas.height, 0.62, 0.06, 0.95, 0.32);
  const topLeftDensity = computeRegionDarkness(bin, warpedCanvas.width, warpedCanvas.height, 0.05, 0.06, 0.38, 0.32);
  const bottomLeftDensity = computeRegionDarkness(bin, warpedCanvas.width, warpedCanvas.height, 0.05, 0.68, 0.38, 0.94);

  if (bottomLeftDensity > topRightDensity * 1.55 && topRightDensity < 0.09 && topLeftDensity < 0.09) {
    return { canvas: rotateCanvas180(warpedCanvas), rotationApplied: 180 };
  }
  return { canvas: warpedCanvas, rotationApplied: 0 };
}

// ============================================================================
// 4. ĐỌC TỶ LỆ PIXEL ĐEN (FILL RATIO) TỪNG Ô TRÒN & PHÂN LOẠI THÔNG MINH
// ============================================================================

function measureBubbleMetrics(bin, gray, w, h, cx, cy, r) {
  const rInner = Math.max(3, r * 0.74);
  const rInnerSq = rInner * rInner;
  const rCore = Math.max(2.5, r * 0.64);
  const rCoreSq = rCore * rCore;
  const x0 = Math.max(0, Math.floor(cx - rInner));
  const x1 = Math.min(w - 1, Math.ceil(cx + rInner));
  const y0 = Math.max(0, Math.floor(cy - rInner));
  const y1 = Math.min(h - 1, Math.ceil(cy + rInner));

  let dark = 0;
  let total = 0;
  let coreSum = 0;
  let coreCnt = 0;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dySq = dy * dy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dSq = dx * dx + dySq;
      if (dSq <= rInnerSq) {
        if (bin[row + x]) dark++;
        total++;
        if (dSq <= rCoreSq) {
          coreSum += gray[row + x];
          coreCnt++;
        }
      }
    }
  }
  // Ước lượng độ sáng giấy nền xung quanh ô tròn (lấy phân vị 75% của 16 điểm vòng ngoài r*1.35 để tránh nét in)
  const ringSamples = [];
  const rPaper = r * 1.35;
  for (let i = 0; i < 16; i++) {
    const a = (i * Math.PI) / 8;
    const px = Math.round(cx + rPaper * Math.cos(a));
    const py = Math.round(cy + rPaper * Math.sin(a));
    if (px >= 0 && px < w && py >= 0 && py < h) {
      ringSamples.push(gray[py * w + px]);
    }
  }
  ringSamples.sort((a, b) => a - b);
  const paperGray = ringSamples.length ? ringSamples[Math.floor((ringSamples.length - 1) * 0.75)] : 220;
  return {
    fillRatio: total > 0 ? dark / total : 0,
    coreGray: coreCnt > 0 ? coreSum / coreCnt : 255,
    paperGray
  };
}

export function classifyBubbleGroup(groupBubbles, options = {}) {
  if (!groupBubbles || groupBubbles.length === 0) {
    return { status: 'blank', selected: null, topFill: 0, secondFill: 0 };
  }
  const { useLocalPaperGray = false, minFillRatio = 0 } = options;

  // Tính độ tối tương đối lõi xám (grayDrop) so với nền giấy của nhóm — cực nhạy với bút chì mờ & vùng bị bóng tối
  const grays = groupBubbles.map((b) => b.coreGray ?? 255).sort((a, b) => a - b);
  const groupPaperGray = grays.length >= 3
    ? grays[Math.floor((grays.length - 1) * 0.7)]
    : Math.max(...groupBubbles.map((b) => Math.max(b.coreGray ?? 0, b.paperGray ?? 0)));

  const scored = groupBubbles.map((b) => {
    const refGray = useLocalPaperGray
      ? (b.paperGray ?? groupPaperGray)
      : (grays.length >= 3 ? groupPaperGray : Math.max(groupPaperGray, b.paperGray ?? 0));
    const grayDrop = b.coreGray != null ? Math.max(0, (refGray - b.coreGray) / Math.max(60, refGray)) : 0;
    // Kết hợp tỷ lệ điểm nhị phân (fillRatio) và độ tối lõi xám (grayDrop)
    // Ô trống (kể cả viền in dày) luôn có grayDrop <= 0.03 nên không bị kéo tăng giả
    const markScore = 0.62 * b.fillRatio + 0.38 * Math.min(1, grayDrop * 2.8);
    return { bubble: b, fillRatio: b.fillRatio, grayDrop, markScore };
  });

  scored.sort((a, b) => b.markScore - a.markScore);
  const top = scored[0];
  const second = scored[1] || { fillRatio: 0, grayDrop: 0, markScore: 0 };
  const tail = scored.slice(2);
  const baseline = tail.length > 0
    ? tail.reduce((s, item) => s + item.markScore, 0) / tail.length
    : Math.min(second.markScore, 0.10);

  if (minFillRatio > 0 && top.fillRatio < minFillRatio) {
    return { status: 'blank', selected: null, topFill: top.fillRatio, secondFill: second.fillRatio };
  }

  const effectiveBlankMax = Math.max(0.18, Math.min(OMR_THRESHOLDS.BLANK_MAX, baseline + 0.10));
  const topContrast = top.markScore - baseline;
  const isFaintClearMark =
    (top.fillRatio >= 0.14 && top.grayDrop >= 0.095 && (top.grayDrop - second.grayDrop) >= 0.055 && top.markScore >= 0.21) ||
    (top.fillRatio >= 0.24 && top.grayDrop >= 0.045 && topContrast >= 0.115 && (top.markScore - second.markScore) >= 0.09);

  if (!isFaintClearMark && (top.markScore < Math.max(0.25, effectiveBlankMax) || topContrast < 0.10)) {
    return { status: 'blank', selected: null, topFill: top.fillRatio, secondFill: second.fillRatio };
  }
  if (
    second.fillRatio >= minFillRatio &&
    second.markScore >= Math.max(0.22, effectiveBlankMax) &&
    (second.markScore - baseline) >= 0.10 &&
    second.grayDrop >= 0.06 &&
    top.markScore - second.markScore < OMR_THRESHOLDS.DOUBLE_DIFF_MAX
  ) {
    if (top.markScore < 0.30) {
      return { status: 'blank', selected: null, topFill: top.fillRatio, secondFill: second.fillRatio };
    }
    return {
      status: 'double',
      selected: null,
      topFill: top.fillRatio,
      secondFill: second.fillRatio,
      candidates: [top.bubble, second.bubble]
    };
  }
  return { status: 'marked', selected: top.bubble, topFill: top.fillRatio, secondFill: second.fillRatio };
}

export function readDigitsSection(bubbles, colsCount) {
  const digits = [];
  const warnings = [];
  const colStatuses = [];
  const byCol = new Map();
  for (const b of bubbles) {
    if (!byCol.has(b.subItem)) byCol.set(b.subItem, []);
    byCol.get(b.subItem).push(b);
  }
  let firstFilled = -1;
  let lastFilled = -1;
  for (let c = 0; c < colsCount; c++) {
    const cls = classifyBubbleGroup(byCol.get(c) || [], { useLocalPaperGray: true, minFillRatio: 0.14 });
    colStatuses.push(cls.status);
    if (cls.status === 'marked') {
      if (firstFilled === -1) firstFilled = c;
      lastFilled = c;
      digits.push(cls.selected.value);
    } else if (cls.status === 'double') {
      if (firstFilled === -1) firstFilled = c;
      lastFilled = c;
      digits.push('?');
    } else {
      digits.push('');
    }
  }
  for (let c = 0; c < colsCount; c++) {
    if (colStatuses[c] === 'double') {
      warnings.push(`Cột ${c + 1} bị tô đúp`);
    } else if (colStatuses[c] === 'blank' && firstFilled !== -1 && c > firstFilled && c < lastFilled) {
      warnings.push(`Cột ${c + 1} bị bỏ trống`);
    }
  }
  return { value: digits.join(''), warnings };
}

/** Coi mực đỏ như giấy trắng để dấu chấm bài không bị tính là ô đã tô. */
function eraseRedInk(rgba) {
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i];
    const g = r - rgba[i + 1];
    if (r > 50 && g > Math.max(18, r * 0.18) && r - rgba[i + 2] > r * 0.1) {
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 235;
    }
  }
  return rgba;
}

function readBubblesFromWarpedCanvas(warpedCanvas, template, calibrationOverride = null) {
  const w = warpedCanvas.width;
  const h = warpedCanvas.height;
  const ctx = warpedCanvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx.getImageData(0, 0, w, h);
  const gray = rgbaToGray(eraseRedInk(imgData.data), w, h);
  const bin = adaptiveThresholdBinary(gray, w, h, 22, 0.85, 13, 178);

  const coordData = generateBubbleCoordinates(template, calibrationOverride);
  const measuredBubbles = snapBlocks(bin, w, h, coordData.bubbles).bubbles.map((b) => {
    const cx = b.x * w;
    const cy = b.y * h;
    const r = b.r * w;
    const { fillRatio, coreGray, paperGray } = measureBubbleMetrics(bin, gray, w, h, cx, cy, r);
    return { ...b, cx, cy, rPx: r, fillRatio, coreGray, paperGray };
  });

  const bySec = {};
  for (const b of measuredBubbles) {
    if (!bySec[b.section]) bySec[b.section] = [];
    bySec[b.section].push(b);
  }

  const issues = [];
  const questionStatuses = { part1: {}, part2: {}, part3: {} };
  const doubleFlags = { part1: {}, part2: {}, part3: {} };
  const doubleBubbleIds = [];
  const part3Cols = {};
  const answers = { part1: {}, part2: {}, part3: {} };

  // SBD & Mã đề
  const sbdCols = template.sections?.sbd?.cols || 6;
  const sbdRead = readDigitsSection(bySec.sbd || [], sbdCols);
  const sbd = sbdRead.value.replace(/\?/g, '');
  if (sbdRead.warnings.length) issues.push(`SBD cần kiểm tra (${sbdRead.warnings.join(', ')})`);

  const codeCols = template.sections?.examCode?.cols || 3;
  const codeRead = readDigitsSection(bySec.examCode || [], codeCols);
  const examCode = codeRead.value.replace(/\?/g, '');
  if (codeRead.warnings.length) issues.push(`Mã đề cần kiểm tra (${codeRead.warnings.join(', ')})`);

  // Phần I (MCQ)
  const p1ByQ = new Map();
  for (const b of bySec.part1 || []) {
    if (!p1ByQ.has(b.question)) p1ByQ.set(b.question, []);
    p1ByQ.get(b.question).push(b);
  }
  for (const [q, group] of p1ByQ.entries()) {
    const cls = classifyBubbleGroup(group);
    questionStatuses.part1[q] = cls.status;
    if (cls.status === 'marked') {
      answers.part1[q] = cls.selected.value;
    } else if (cls.status === 'double') {
      answers.part1[q] = '';
      doubleFlags.part1[q] = true;
      (cls.candidates || []).forEach((cand) => {
        if (cand?.id) doubleBubbleIds.push(cand.id);
      });
      issues.push(`P.I Câu ${q} tô đúp/mờ`);
    } else {
      answers.part1[q] = '';
    }
  }

  // Phần II (Đúng/Sai)
  const p2ByQSub = new Map();
  for (const b of bySec.part2 || []) {
    const k = `${b.question}_${b.subItem}`;
    if (!p2ByQSub.has(k)) p2ByQSub.set(k, { q: b.question, sub: b.subItem, list: [] });
    p2ByQSub.get(k).list.push(b);
  }
  for (const { q, sub, list } of p2ByQSub.values()) {
    if (!answers.part2[q]) answers.part2[q] = { a: '', b: '', c: '', d: '' };
    if (!questionStatuses.part2[q]) questionStatuses.part2[q] = {};
    const cls = classifyBubbleGroup(list);
    questionStatuses.part2[q][sub] = cls.status;
    if (cls.status === 'marked') {
      answers.part2[q][sub] = cls.selected.value;
    } else if (cls.status === 'double') {
      answers.part2[q][sub] = '';
      doubleFlags.part2[`${q}_${sub}`] = true;
      (cls.candidates || []).forEach((cand) => {
        if (cand?.id) doubleBubbleIds.push(cand.id);
      });
      issues.push(`P.II Câu ${q}${sub} tô đúp`);
    } else {
      answers.part2[q][sub] = '';
    }
  }

  // Phần III (Trả lời ngắn)
  const p3ByQCol = new Map();
  for (const b of bySec.part3 || []) {
    if (!p3ByQCol.has(b.question)) p3ByQCol.set(b.question, new Map());
    const colMap = p3ByQCol.get(b.question);
    if (!colMap.has(b.subItem)) colMap.set(b.subItem, []);
    colMap.get(b.subItem).push(b);
  }
  const colsPerP3 = template.sections?.part3?.colsPerQuestion || 4;
  for (const [q, colMap] of p3ByQCol.entries()) {
    const colVals = [];
    let hasDouble = false;
    for (let c = 0; c < colsPerP3; c++) {
      const cls = classifyBubbleGroup(colMap.get(c) || [], { minFillRatio: 0.14 });
      if (cls.status === 'marked') {
        colVals.push(cls.selected.value);
      } else if (cls.status === 'double') {
        colVals.push('?');
        hasDouble = true;
        (cls.candidates || []).forEach((cand) => {
          if (cand?.id) doubleBubbleIds.push(cand.id);
        });
      } else {
        colVals.push('');
      }
    }
    const chars = colVals.join('');
    part3Cols[q] = colVals;
    answers.part3[q] = chars;
    questionStatuses.part3[q] = hasDouble ? 'double' : chars ? 'marked' : 'blank';
    if (hasDouble) {
      doubleFlags.part3[q] = true;
      issues.push(`P.III Câu ${q} có cột tô đúp`);
    }
  }

  return {
    sbd,
    examCode,
    answers,
    part3Cols,
    doubleFlags,
    doubleBubbleIds,
    questionStatuses,
    issues,
    bubbles: measuredBubbles,
    sectionBoxes: coordData.sectionBoxes
  };
}

// ============================================================================
// 5. HÀM XỬ LÝ ẢNH CHÍNH & CHẤM LẠI ẢNH ĐÃ CĂN PHẲNG
// ============================================================================

export async function processSheetImage(sourceElement, template, calibrationOverride = null) {
  const natW = sourceElement.naturalWidth || sourceElement.videoWidth || sourceElement.width;
  const natH = sourceElement.naturalHeight || sourceElement.videoHeight || sourceElement.height;
  if (!natW || !natH) {
    throw new Error('Không đọc được kích thước ảnh phiếu trả lời. Vui lòng thử chọn lại ảnh rõ nét định dạng JPG hoặc PNG.');
  }

  // Nếu ảnh chụp nằm ngang (landscape), xoay 90° sang dọc trước khi tìm góc
  const srcCanvas = document.createElement('canvas');
  let rotationApplied = 0;
  if (natW > natH * 1.15) {
    srcCanvas.width = natH;
    srcCanvas.height = natW;
    const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    sCtx.translate(srcCanvas.width, 0);
    sCtx.rotate(Math.PI / 2);
    sCtx.drawImage(sourceElement, 0, 0);
    rotationApplied = 90;
  } else {
    srcCanvas.width = natW;
    srcCanvas.height = natH;
    const sCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    sCtx.drawImage(sourceElement, 0, 0);
  }

  // Giảm kích thước tạm về max 900px để tìm 4 ô định vị cực nhanh (~25ms)
  const maxDetectSide = 1400;
  const detectScale = Math.min(1, maxDetectSide / Math.max(srcCanvas.width, srcCanvas.height));
  const detCanvas = document.createElement('canvas');
  detCanvas.width = Math.max(1, Math.round(srcCanvas.width * detectScale));
  detCanvas.height = Math.max(1, Math.round(srcCanvas.height * detectScale));
  const detCtx = detCanvas.getContext('2d', { willReadFrequently: true });
  detCtx.drawImage(srcCanvas, 0, 0, detCanvas.width, detCanvas.height);

  const detImageData = detCtx.getImageData(0, 0, detCanvas.width, detCanvas.height);
  // Giới hạn ảnh nguồn trước khi warp để tránh tốn RAM trên điện thoại 48MP
  const s = Math.min(1, 1800 / Math.max(srcCanvas.width, srcCanvas.height));
  const warpSrcCanvas = document.createElement('canvas');
  warpSrcCanvas.width = Math.round(srcCanvas.width * s);
  warpSrcCanvas.height = Math.round(srcCanvas.height * s);
  const warpCtx = warpSrcCanvas.getContext('2d', { willReadFrequently: true });
  warpCtx.drawImage(srcCanvas, 0, 0, warpSrcCanvas.width, warpSrcCanvas.height);
  const warpSrcData = warpCtx.getImageData(0, 0, warpSrcCanvas.width, warpSrcCanvas.height);
  const warpFrom = (pts) => warpPerspectiveCanvas(warpSrcData, pts.map((p) => ({ x: p.x * s, y: p.y * s })), WARPED_WIDTH, WARPED_HEIGHT);

  const { bubbles } = generateBubbleCoordinates(template, calibrationOverride);
  let best = null;
  const candidates = template.tableCorners
    ? findTableQuads(detImageData, template.tableCorners)
    : [...matchCornersToTemplate(detImageData, bubbles), ...findCornerCandidates(detImageData)];
  for (const set of candidates) {
    const srcSet = set.map((p) => ({ x: p.x / detectScale, y: p.y / detectScale }));
    if (!template.tableCorners && !validateSheetQuad(srcSet, srcCanvas.width, srcCanvas.height, { minAreaFrac: 0.16, minSidePx: 260 }).ok) {
      continue;
    }
    const canvas = warpFrom(srcSet);
    const data = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
    const bin = adaptiveThresholdBinary(rgbaToGray(data.data, canvas.width, canvas.height), canvas.width, canvas.height, 20, 0.85, 14, 175);
    const uprightScore = snapBlocks(bin, canvas.width, canvas.height, bubbles, false).score;
    const flippedScore = uprightScore > 0.9 ? 0 : snapBlocks(bin, canvas.width, canvas.height, bubbles, true).score;
    const score = Math.max(uprightScore, flippedScore);
    console.debug('khớp mẫu', score.toFixed(3));
    if (!best || score > best.score) best = { canvas, bin, uprightScore, flippedScore, score };
    if (score > 0.9) break;
  }

  // Không chắc 4 góc (méo bất thường, thiếu góc) hoặc phiếu quá nhỏ -> không chấm
  const perspectiveFallback = !best || best.score < MIN_TEMPLATE_MATCH;
  if (perspectiveFallback) {
    return {
      sbd: '',
      examCode: '',
      answers: { part1: {}, part2: {}, part3: {} },
      part3Cols: {},
      doubleFlags: { part1: {}, part2: {}, part3: {} },
      doubleBubbleIds: [],
      questionStatuses: { part1: {}, part2: {}, part3: {} },
      issues: [REJECT_RETAKE_MSG],
      bubbles: [],
      sectionBoxes: {},
      warpedDataUrl: '',
      rotationApplied,
      rotatedDegrees: rotationApplied,
      fiducialsFound: false,
      templateScore: best ? Math.round(best.score * 100) / 100 : 0,
      betterTemplateId: null,
      perspectiveFallback: true,
      rejectReason: REJECT_RETAKE_MSG
    };
  }

  let warpedCanvas = best.canvas;
  const oriented = autoOrientWarpedCanvas(warpedCanvas, template, calibrationOverride, best);
  warpedCanvas = oriented.canvas;
  rotationApplied = (rotationApplied + oriented.rotationApplied) % 360;

  const read = readBubblesFromWarpedCanvas(warpedCanvas, template, calibrationOverride);

  return {
    ...read,
    warpedDataUrl: warpedCanvas.toDataURL('image/jpeg', 0.88),
    rotationApplied,
    rotatedDegrees: rotationApplied,
    fiducialsFound: true,
    templateScore: Math.round(best.score * 100) / 100,
    betterTemplateId: findBetterTemplate(best, template),
    perspectiveFallback: false,
    rejectReason: ''
  };
}

/**
 * Cứu bài bị gấp/mất góc bằng 4 điểm kéo thả thủ công (cornersNorm: [TL, TR, BR, BL] trong 0..1)
 */
export async function processSheetImageWithManualCorners(sourceElement, cornersNorm, template, calibrationOverride = null) {
  const natW = sourceElement.naturalWidth || sourceElement.videoWidth || sourceElement.width;
  const natH = sourceElement.naturalHeight || sourceElement.videoHeight || sourceElement.height;
  if (!natW || !natH) {
    throw new Error('Không đọc được kích thước ảnh để căn phẳng thủ công. Vui lòng chọn lại ảnh hợp lệ.');
  }

  const maxWarpSrc = 1800;
  const scale = Math.min(1, maxWarpSrc / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceElement, 0, 0, w, h);

  const srcData = ctx.getImageData(0, 0, w, h);
  const srcCorners = cornersNorm.map((pt) => ({
    x: Math.max(0, Math.min(w - 1, pt.x * w)),
    y: Math.max(0, Math.min(h - 1, pt.y * h))
  }));

  let warpedCanvas = warpPerspectiveCanvas(srcData, srcCorners, WARPED_WIDTH, WARPED_HEIGHT);
  const oriented = autoOrientWarpedCanvas(warpedCanvas, template, calibrationOverride);
  warpedCanvas = oriented.canvas;

  const read = readBubblesFromWarpedCanvas(warpedCanvas, template, calibrationOverride);
  return {
    ...read,
    warpedDataUrl: warpedCanvas.toDataURL('image/jpeg', 0.88),
    rotationApplied: oriented.rotationApplied,
    rotatedDegrees: oriented.rotationApplied,
    fiducialsFound: true,
    perspectiveFallback: false,
    manualCropped: true
  };
}

export async function reprocessWarpedImage(warpedSource, template, calibrationOverride = null) {
  const img = typeof warpedSource === 'string'
    ? await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Không thể nạp lại ảnh đã căn phẳng.'));
        el.src = warpedSource;
      })
    : warpedSource;

  const canvas = document.createElement('canvas');
  canvas.width = WARPED_WIDTH;
  canvas.height = WARPED_HEIGHT;
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(img, 0, 0, WARPED_WIDTH, WARPED_HEIGHT);

  const read = readBubblesFromWarpedCanvas(canvas, template, calibrationOverride);
  return {
    ...read,
    warpedDataUrl: typeof warpedSource === 'string' ? warpedSource : canvas.toDataURL('image/jpeg', 0.88)
  };
}

// ============================================================================
// 6. QUÉT CAMERA TRỰC TIẾP (AUTO-CAPTURE)
// ============================================================================

let camScratchCanvas = null;

export function detectCornersOnVideoFrame(videoEl, template) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return { found: false, foundCount: 0, corners: null, partialCorners: [null, null, null, null] };
  }
  const maxSide = template?.tableCorners ? 900 : 400;
  const scale = Math.min(1, maxSide / Math.max(videoEl.videoWidth, videoEl.videoHeight));
  const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
  const h = Math.max(1, Math.round(videoEl.videoHeight * scale));

  if (!camScratchCanvas) camScratchCanvas = document.createElement('canvas');
  if (camScratchCanvas.width !== w || camScratchCanvas.height !== h) {
    camScratchCanvas.width = w;
    camScratchCanvas.height = h;
  }

  const ctx = camScratchCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(videoEl, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  if (template?.tableCorners) {
    const quad = findTableQuads(imgData, template.tableCorners)[0];
    const corners = quad ? quad.map((p) => ({ x: p.x / w, y: p.y / h })) : null;
    return { found: !!corners, foundCount: corners ? 4 : 0, corners, partialCorners: corners || [null, null, null, null] };
  }
  return detectFiducialCornersPartial(imgData);
}

export function maxCornerDrift(c1, c2) {
  if (!c1 || !c2 || c1.length !== 4 || c2.length !== 4) return Infinity;
  let maxD = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(c1[i].x - c2[i].x, c1[i].y - c2[i].y);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

// ============================================================================
// 7. VẼ KẾT QUẢ CHẤM TRỰC QUAN, DEBUG GRID, HIT-TEST & PHIẾU TRẢ BÀI CÁ NHÂN
// ============================================================================

export function drawGradedOverlay(canvas, warpedImg, template, omrResult, gradeResult, options = {}) {
  const {
    showDebugGrid = false,
    calibrationOverride = null,
    highlightSection = null
  } = options;
  canvas.width = WARPED_WIDTH;
  canvas.height = WARPED_HEIGHT;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, WARPED_WIDTH, WARPED_HEIGHT);
  if (warpedImg) {
    ctx.drawImage(warpedImg, 0, 0, WARPED_WIDTH, WARPED_HEIGHT);
  }

  const coordData = generateBubbleCoordinates(template, calibrationOverride);

  // Chế độ Debug Grid: vẽ khung bao từng vùng + toàn bộ tâm/vòng tròn mẫu phiếu
  if (showDebugGrid) {
    ctx.save();
    for (const [secKey, box] of Object.entries(coordData.sectionBoxes || {})) {
      const x = box.x0 * WARPED_WIDTH;
      const y = box.y0 * WARPED_HEIGHT;
      const bw = (box.x1 - box.x0) * WARPED_WIDTH;
      const bh = (box.y1 - box.y0) * WARPED_HEIGHT;
      const isHighlighted = highlightSection && highlightSection === secKey;
      ctx.strokeStyle = isHighlighted ? 'rgba(245, 158, 11, 0.98)' : 'rgba(14, 165, 233, 0.9)';
      ctx.lineWidth = isHighlighted ? 4 : 2.5;
      ctx.setLineDash(isHighlighted ? [] : [8, 4]);
      ctx.strokeRect(x, y, bw, bh);
      ctx.setLineDash([]);
      const dbgSecNames = { sbd: 'SBD', examCode: 'MÃ ĐỀ', part1: 'PHẦN I', part2: 'PHẦN II', part3: 'PHẦN III' };
      const dbgLabel = dbgSecNames[secKey] || secKey.toUpperCase();
      ctx.font = 'bold 13px sans-serif';
      const lblW = Math.ceil(ctx.measureText(dbgLabel).width) + 12;
      const lblX = Math.max(4, Math.min(x, WARPED_WIDTH - lblW - 4));
      const lblY = Math.max(4, y - 22);
      ctx.fillStyle = isHighlighted ? 'rgba(217, 119, 6, 0.95)' : 'rgba(14, 165, 233, 0.92)';
      ctx.fillRect(lblX, lblY, lblW, 20);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(dbgLabel, lblX + 6, lblY + 10);
    }

    ctx.strokeStyle = 'rgba(14, 165, 233, 0.55)';
    ctx.lineWidth = 1.4;
    for (const b of coordData.bubbles) {
      ctx.beginPath();
      ctx.arc(b.x * WARPED_WIDTH, b.y * WARPED_HEIGHT, b.r * WARPED_WIDTH, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (!omrResult) return;

  // Vòng đánh dấu to hết mức có thể mà không chạm tâm ô bên cạnh
  const DOUBLE_COLOR = '#9333ea'; // tím: khác hẳn vàng (đáp án đúng) và đỏ (sai)
  const DOUBLE_FILL = 'rgba(147, 51, 234, 0.30)';
  const drawCircle = (b, color, lineWidth = 3.2, fill = null) => {
    const cx = b.x * WARPED_WIDTH;
    const cy = b.y * WARPED_HEIGHT;
    const r = b.r * WARPED_WIDTH * 1.28;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth * 1.35;
    if (color === DOUBLE_COLOR) ctx.setLineDash([6, 3]); // nét đứt: nhận ra được cả khi in đen trắng
    ctx.stroke();
    ctx.restore();
  };

  const doubleIdSet = new Set(omrResult.doubleBubbleIds || []);

  // Phần I
  const p1Details = new Map((gradeResult?.part1?.details || []).map((d) => [d.question, d]));
  for (const b of coordData.bySection.part1 || []) {
    const det = p1Details.get(b.question);
    const isDoubleQ = Boolean(omrResult.doubleFlags?.part1?.[b.question] || omrResult.questionStatuses?.part1?.[b.question] === 'double');
    const stuVal = omrResult.answers?.part1?.[b.question];

    if (isDoubleQ && (doubleIdSet.size === 0 || doubleIdSet.has(b.id))) {
      drawCircle(b, DOUBLE_COLOR, 3.5, DOUBLE_FILL);
    } else if (det) {
      if (stuVal === b.value) {
        if (det.isCorrect) {
          drawCircle(b, '#10b981', 3.6, 'rgba(16, 185, 129, 0.22)');
        } else {
          drawCircle(b, '#ef4444', 3.6, 'rgba(239, 68, 68, 0.22)');
        }
      } else if (!det.isCorrect && det.key === b.value) {
        drawCircle(b, '#eab308', 3.2, 'rgba(234, 179, 8, 0.18)');
      }
    }
  }

  // Phần II
  const p2Details = new Map((gradeResult?.part2?.details || []).map((d) => [d.question, d]));
  for (const b of coordData.bySection.part2 || []) {
    const det = p2Details.get(b.question)?.subDetails?.[b.subItem];
    const stuVal = omrResult.answers?.part2?.[b.question]?.[b.subItem];
    const isDoubleSub = Boolean(
      omrResult.doubleFlags?.part2?.[`${b.question}_${b.subItem}`] ||
      omrResult.questionStatuses?.part2?.[b.question]?.[b.subItem] === 'double'
    );

    if (isDoubleSub && (doubleIdSet.size === 0 || doubleIdSet.has(b.id))) {
      drawCircle(b, DOUBLE_COLOR, 3.0, DOUBLE_FILL);
    } else if (det) {
      if (stuVal === b.value) {
        drawCircle(b, det.isCorrect ? '#10b981' : '#ef4444', 3.4, det.isCorrect ? 'rgba(16,185,129,0.22)' : 'rgba(239,68,68,0.22)');
      } else if (!det.isCorrect && det.key === b.value) {
        drawCircle(b, '#eab308', 3.0, 'rgba(234,179,8,0.18)');
      }
    }
  }

  // Phần III (kèm vòng vàng đáp án đúng và nhãn đáp án khi học sinh làm sai/bỏ trống)
  const colsPerP3 = template.sections?.part3?.colsPerQuestion || 4;
  const parsePart3KeyCols = (rawKey) => {
    const firstCandidate = String(rawKey || '').split(/[;|]/).map((s) => s.trim()).find(Boolean) || '';
    if (!firstCandidate) return { display: '', cols: [] };
    let norm = firstCandidate.replace(/\s+/g, '').replace(/[−–—]/g, '-').replace(/\./g, ',');
    if (norm.startsWith(',')) norm = `0${norm}`;
    return { display: norm, cols: norm.slice(0, colsPerP3).split('') };
  };

  const p3Details = new Map((gradeResult?.part3?.details || []).map((d) => [d.question, d]));
  const p3KeyMap = new Map();
  for (const [q, det] of p3Details.entries()) {
    p3KeyMap.set(q, parsePart3KeyCols(det.key));
  }

  const p3Bounds = new Map();
  for (const b of coordData.bySection.part3 || []) {
    const det = p3Details.get(b.question);
    if (!p3Bounds.has(b.question)) {
      p3Bounds.set(b.question, { minX: b.x, maxX: b.x, minY: b.y });
    } else {
      const box = p3Bounds.get(b.question);
      if (b.x < box.minX) box.minX = b.x;
      if (b.x > box.maxX) box.maxX = b.x;
      if (b.y < box.minY) box.minY = b.y;
    }

    const isDoubleP3 = Boolean(omrResult.doubleFlags?.part3?.[b.question] || omrResult.questionStatuses?.part3?.[b.question] === 'double');
    const colArr = omrResult.part3Cols?.[b.question];
    const stuStr = String(omrResult.answers?.part3?.[b.question] || '');
    const charAtCol = Array.isArray(colArr) ? colArr[b.subItem] : stuStr[b.subItem];
    const isColDouble = charAtCol === '?' || (isDoubleP3 && doubleIdSet.has(b.id));
    const keyInfo = p3KeyMap.get(b.question);
    const keyCharAtCol = keyInfo?.cols?.[b.subItem] || '';

    if (isColDouble && (doubleIdSet.size === 0 || doubleIdSet.has(b.id))) {
      drawCircle(b, DOUBLE_COLOR, 3.2, DOUBLE_FILL);
    } else if (det) {
      const isStuMarked = Boolean(charAtCol && charAtCol !== '?' && charAtCol === b.value);
      const isKeyTarget = Boolean(!det.isCorrect && keyCharAtCol && keyCharAtCol === b.value);
      if (isStuMarked) {
        drawCircle(b, det.isCorrect ? '#10b981' : '#ef4444', 3.2, det.isCorrect ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)');
        // Nếu thí sinh tô đúng ký tự ở cột này nhưng sai ở cột khác, vẽ thêm viền vàng nét đứt bên ngoài
        if (isKeyTarget) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(b.x * WARPED_WIDTH, b.y * WARPED_HEIGHT, b.r * WARPED_WIDTH * 1.65, 0, Math.PI * 2);
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = '#eab308';
          ctx.lineWidth = 2.6;
          ctx.stroke();
          ctx.restore();
        }
      } else if (isKeyTarget) {
        drawCircle(b, '#eab308', 3.2, 'rgba(234, 179, 8, 0.20)');
      }
    }
  }

  // Vẽ nhãn nhỏ đáp án đúng phía trên mỗi câu Phần III làm sai/bỏ trống để giáo viên dò nhanh
  for (const [q, det] of p3Details.entries()) {
    if (det.isCorrect) continue;
    const keyInfo = p3KeyMap.get(q);
    const box = p3Bounds.get(q);
    if (!keyInfo?.display || !box) continue;
    const label = `ĐA: ${keyInfo.display}`;
    const centerX = ((box.minX + box.maxX) / 2) * WARPED_WIDTH;
    const badgeY = Math.max(16, box.minY * WARPED_HEIGHT - 32);
    ctx.save();
    ctx.font = 'bold 20px sans-serif';
    const tw = Math.ceil(ctx.measureText(label).width);
    const bw = tw + 14;
    const bh = 28;
    const bx = Math.max(4, Math.min(WARPED_WIDTH - bw - 4, centerX - bw / 2));
    const by = badgeY - bh / 2;
    ctx.fillStyle = 'rgba(254, 249, 195, 0.96)';
    ctx.strokeStyle = '#ca8a04';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(bx, by, bw, bh, 5) : ctx.rect(bx, by, bw, bh);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#854d0e';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + bw / 2, by + bh / 2 + 0.5);
    ctx.restore();
  }
}

export function hitTestBubble(normX, normY, template, calibrationOverride = null) {
  const coordData = generateBubbleCoordinates(template, calibrationOverride);
  let best = null;
  let bestDist = Infinity;

  for (const b of coordData.bubbles) {
    if (!['part1', 'part2', 'part3'].includes(b.section)) continue;
    const d = Math.hypot(normX - b.x, normY - b.y);
    const hitRadius = b.r * 2.1;
    if (d <= hitRadius && d < bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
}

/**
 * Kết xuất ảnh phiếu đã chấm kèm khung tổng kết điểm số rõ ràng ở góc trên cùng
 * (Họ tên, SBD, Mã đề, Điểm từng phần, Tổng điểm) để trả bài cá nhân (.zip)
 */
export async function renderGradedSheetToBlob(warpedSource, template, omrResult, gradeResult, studentMeta = {}, calibrationOverride = null) {
  const img = typeof warpedSource === 'string'
    ? await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Không thể tải ảnh để xuất file trả bài.'));
        el.src = warpedSource;
      })
    : warpedSource;

  const canvas = document.createElement('canvas');
  drawGradedOverlay(canvas, img, template, omrResult, gradeResult, {
    showDebugGrid: false,
    calibrationOverride
  });

  const ctx = canvas.getContext('2d');
  const rawSubject = String(studentMeta.examSubject || '').trim();
  const rawExamName = String(studentMeta.examName || '').trim();
  const subjectPart = rawSubject ? (/^môn(?:\s|$)/i.test(rawSubject) ? rawSubject : `Môn ${rawSubject}`) : '';
  const examLine = [subjectPart, rawExamName].filter(Boolean).join(' • ');

  const rawName = String(studentMeta.name || '').trim();
  const isPlaceholderName = !rawName || /^(ngoài danh sách(?: lớp)?|chưa khớp tên)$/i.test(rawName);
  const rawClass = String(studentMeta.className || '').trim();
  let studentLine = '';
  if (!isPlaceholderName) {
    studentLine = rawClass ? `${rawName} (${rawClass})` : rawName;
  } else if (rawClass) {
    studentLine = /^lớp(?:\s|$)/i.test(rawClass) ? rawClass : `Lớp ${rawClass}`;
  }

  const sbd = studentMeta.sbd || omrResult?.sbd || '---';
  const examCode = gradeResult?.resolvedExamCode || omrResult?.examCode || '---';
  const totalScore = gradeResult?.totalScore ?? 0;
  const maxScore = gradeResult?.maxScore ?? 10;

  const p1 = gradeResult?.part1?.score ?? 0;
  const p2 = gradeResult?.part2?.score ?? 0;
  const p3 = gradeResult?.part3?.score ?? 0;

  const drawFittedText = (text, x, y, maxW, weight, maxPx, minPx = 11) => {
    let size = maxPx;
    ctx.font = `${weight} ${size}px sans-serif`;
    while (size > minPx && ctx.measureText(text).width > maxW) {
      size = Math.max(minPx, size - 0.5);
      ctx.font = `${weight} ${size}px sans-serif`;
    }
    ctx.fillText(text, x, y, maxW);
  };

  const leftLines = [];
  if (examLine) leftLines.push({ text: examLine, color: '#475569', weight: 'bold', maxPx: 14, minPx: 10.5 });
  if (studentLine) leftLines.push({ text: studentLine, color: '#0f172a', weight: 'bold', maxPx: 20, minPx: 12 });
  leftLines.push({ text: `SBD: ${sbd}   •   Mã đề: ${examCode}`, color: '#334155', weight: '600', maxPx: 15, minPx: 11 });
  leftLines.push({ text: `P.I: ${p1}đ   |   P.II: ${p2}đ   |   P.III: ${p3}đ`, color: '#0f766e', weight: 'bold', maxPx: 14.5, minPx: 11 });

  // Khung tổng kết điểm số sắc nét ở góc trên cùng bên trái (đủ chỗ cho tối đa 4 dòng)
  ctx.save();
  const boxX = 20;
  const boxY = 16;
  const boxW = 640;
  const boxH = leftLines.length >= 4 ? 148 : 124;

  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
  ctx.strokeStyle = '#0f766e';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxW, boxH, 14);
  ctx.fill();
  ctx.stroke();

  // Ô tổng điểm nổi bật bên phải khung
  const scoreBoxW = 172;
  const scoreBoxX = boxX + boxW - scoreBoxW - 10;
  const scoreCenterX = scoreBoxX + scoreBoxW / 2;
  ctx.fillStyle = '#0f766e';
  ctx.beginPath();
  ctx.roundRect(scoreBoxX, boxY + 10, scoreBoxW, boxH - 20, 10);
  ctx.fill();

  const scoreMidY = boxY + boxH / 2;
  ctx.fillStyle = '#ccfbf1';
  ctx.font = 'bold 14px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TỔNG ĐIỂM', scoreCenterX, scoreMidY - 26);

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 38px sans-serif';
  ctx.fillText(`${totalScore}`, scoreCenterX, scoreMidY + 16, scoreBoxW - 16);

  ctx.fillStyle = '#99f6e4';
  ctx.font = '600 13px sans-serif';
  ctx.fillText(`/ ${maxScore} điểm`, scoreCenterX, scoreMidY + 38, scoreBoxW - 16);

  // Thông tin kỳ thi, thí sinh & điểm từng phần bên trái (tự co chữ, không đè ô Tổng điểm)
  const leftMaxW = boxW - scoreBoxW - 44;
  ctx.textAlign = 'left';
  const yPositions = leftLines.length === 4
    ? [boxY + 32, boxY + 64, boxY + 97, boxY + 128]
    : leftLines.length === 3
      ? [boxY + 36, boxY + 70, boxY + 104]
      : [boxY + 46, boxY + 88];
  leftLines.forEach((line, i) => {
    ctx.fillStyle = line.color;
    drawFittedText(line.text, boxX + 18, yPositions[i], leftMaxW, line.weight, line.maxPx, line.minPx);
  });
  ctx.restore();

  return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9));
}
