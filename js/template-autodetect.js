/**
 * js/template-autodetect.js
 * Lõi tự động nhận diện mẫu phiếu OMR thuần JavaScript (100% Offline, không OpenCV):
 * 1. Căn phẳng theo 4 ô vuông đen định vị -> không có thì dò mép giấy -> không được thì báo cần kéo 4 góc.
 * 2. Dò ô tròn / ô oval từ ImageData (Adaptive Threshold + Connected Components + lọc kích thước/độ tròn).
 * 3. Gom cụm vùng theo không gian -> chia hàng/cột -> đoán loại vùng:
 *    - 10 hàng số 0-9: SBD (nhiều cột) / Mã đề (ít cột)
 *    - 4 lựa chọn/hàng (hoặc bội số 4): Phần I (ABCD)
 *    - 4 hàng × cặp 2 cột Đúng/Sai: Phần II (Đúng/Sai a-d)
 *    - 12 hàng có dấu '-' và ',' ở 2 hàng đầu: Phần III (Trả lời ngắn)
 * 4. Đánh số câu theo thứ tự đọc và trả về tọa độ chuẩn hóa từng ô + vùng không chắc (uncertain: true -> tô vàng).
 */

import {
  WARPED_WIDTH,
  WARPED_HEIGHT,
  adaptiveThresholdBinary,
  detectFiducialCornersFromImageData,
  detectFiducialCornersPartial,
  solveHomography
} from './omr-engine.js';

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function rgbaToGray(data, width, height) {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  return gray;
}

/**
 * Biến đổi phối cảnh Bilinear từ 4 góc (srcCorners theo pixel: [TL, TR, BR, BL])
 * về ImageData kích thước đích (dstW x dstH). Chạy thuần JS (tương thích cả Node.js & Browser).
 */
export function warpImageDataPerspective(srcImageData, srcCorners, dstW = WARPED_WIDTH, dstH = WARPED_HEIGHT) {
  const { data: srcData, width: srcW, height: srcH } = srcImageData;
  const dstPts = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 }
  ];
  // Ánh xạ ngược: dst -> src
  const H = solveHomography(dstPts, srcCorners);
  if (!H) return null;

  const outData = new Uint8ClampedArray(dstW * dstH * 4);
  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];

  for (let y = 0; y < dstH; y++) {
    const rowOff = y * dstW * 4;
    const h1y = h1 * y + h2;
    const h4y = h4 * y + h5;
    const h7y = h7 * y + h8;
    for (let x = 0; x < dstW; x++) {
      const denom = h6 * x + h7y;
      const sx = (h0 * x + h1y) / denom;
      const sy = (h3 * x + h4y) / denom;
      const di = rowOff + x * 4;

      if (sx < 0 || sy < 0 || sx >= srcW - 1 || sy >= srcH - 1) {
        outData[di] = 255;
        outData[di + 1] = 255;
        outData[di + 2] = 255;
        outData[di + 3] = 255;
        continue;
      }

      const x0 = sx | 0;
      const y0 = sy | 0;
      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + srcW * 4;
      const i11 = i01 + 4;

      outData[di] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      outData[di + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      outData[di + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      outData[di + 3] = 255;
    }
  }
  return { data: outData, width: dstW, height: dstH };
}

/**
 * Dò 4 góc mép tờ giấy sáng trên nền tối/tương phản (khi phiếu thiếu 4 ô định vị).
 * Trả về [TL, TR, BR, BL] theo pixel hoặc null nếu không phân biệt rõ tờ giấy.
 */
export function detectPaperEdgeCorners(imageData) {
  const { data, width: w, height: h } = imageData;
  const gray = rgbaToGray(data, w, h);

  // Tính ngưỡng sáng Otsu đơn giản trên lưới lấy mẫu bước 2
  const hist = new Int32Array(256);
  let totalSamples = 0;
  for (let y = 0; y < h; y += 2) {
    const off = y * w;
    for (let x = 0; x < w; x += 2) {
      hist[gray[off + x]]++;
      totalSamples++;
    }
  }
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * hist[i];
  let sumB = 0, wB = 0, maxVar = -1, threshold = 160;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = totalSamples - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }

  // Kiểm tra viền ảnh: nếu viền ảnh đã là nền trắng sáng (ảnh PDF scan phẳng), không cần cắt mép
  let borderBright = 0, borderTotal = 0;
  for (let x = 0; x < w; x += 4) {
    if (gray[x] >= threshold) borderBright++;
    if (gray[(h - 1) * w + x] >= threshold) borderBright++;
    borderTotal += 2;
  }
  for (let y = 0; y < h; y += 4) {
    if (gray[y * w] >= threshold) borderBright++;
    if (gray[y * w + (w - 1)] >= threshold) borderBright++;
    borderTotal += 2;
  }
  if (borderTotal > 0 && borderBright / borderTotal > 0.78) {
    // Ảnh đã phẳng sẵn (ví dụ PDF xuất trực tiếp)
    return null;
  }

  // Tìm 4 cực trị của vùng giấy sáng (TL: min x+y, TR: max x-y, BR: max x+y, BL: min x-y)
  let tl = null, tr = null, br = null, bl = null;
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  let brightCount = 0;

  const step = Math.max(2, Math.round(Math.min(w, h) / 280));
  for (let y = step; y < h - step; y += step) {
    const off = y * w;
    for (let x = step; x < w - step; x += step) {
      if (gray[off + x] < Math.max(125, threshold)) continue;
      // Kiểm tra 4 láng giềng để bỏ nhiễu đơn điểm
      if (gray[off + x - step] < 110 || gray[off + x + step] < 110) continue;
      brightCount++;
      const s = x + y;
      const d = x - y;
      if (s < minSum) { minSum = s; tl = { x, y }; }
      if (s > maxSum) { maxSum = s; br = { x, y }; }
      if (d > maxDiff) { maxDiff = d; tr = { x, y }; }
      if (d < minDiff) { minDiff = d; bl = { x, y }; }
    }
  }

  if (!tl || !tr || !br || !bl) return null;

  // Kiểm tra diện tích tứ giác (Shoelace) phải chiếm >= 28% diện tích ảnh
  const pts = [tl, tr, br, bl];
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  const quadArea = Math.abs(area2) / 2;
  const imgArea = w * h;
  if (quadArea < imgArea * 0.28 || brightCount < 80) return null;

  return [tl, tr, br, bl];
}

/**
 * Căn phẳng ảnh mẫu phiếu theo thứ tự ưu tiên:
 * 1) 4 ô vuông đen định vị
 * 2) Mép tờ giấy
 * 3) Nếu ảnh PDF/PNG đã phẳng sẵn (nền trắng sạch) -> dùng trực tiếp toàn khung (hasFiducials = false)
 * 4) Nếu chụp nghiêng thiếu góc không rõ mép -> trả về needsManualCorners = true
 */
export function autoFlattenImageData(srcImageData) {
  const { width: w, height: h } = srcImageData;

  // Bước 1: Thử 4 ô vuông đen định vị
  const fiducials = detectFiducialCornersFromImageData(srcImageData);
  if (fiducials && fiducials.length === 4) {
    const warped = warpImageDataPerspective(srcImageData, fiducials, WARPED_WIDTH, WARPED_HEIGHT);
    if (warped) {
      return {
        imageData: warped,
        flattenMethod: 'fiducials',
        hasFiducials: true,
        needsManualCorners: false,
        fiducialCount: 4
      };
    }
  }

  const partial = detectFiducialCornersPartial(srcImageData);
  const fidCount = partial?.foundCount || 0;

  // Bước 2: Thử dò 4 góc mép giấy
  const paperCorners = detectPaperEdgeCorners(srcImageData);
  if (paperCorners) {
    const warped = warpImageDataPerspective(srcImageData, paperCorners, WARPED_WIDTH, WARPED_HEIGHT);
    if (warped) {
      return {
        imageData: warped,
        flattenMethod: 'paper_edges',
        hasFiducials: false,
        needsManualCorners: false,
        fiducialCount: fidCount
      };
    }
  }

  // Bước 3: Kiểm tra xem ảnh đã là trang giấy phẳng (tỷ lệ gần A4/A5, viền trắng sáng) hay là ảnh chụp cần kéo tay
  const gray = rgbaToGray(srcImageData.data, w, h);
  let borderBright = 0, borderTotal = 0;
  for (let x = 0; x < w; x += 4) {
    if (gray[x] > 210) borderBright++;
    if (gray[(h - 1) * w + x] > 210) borderBright++;
    borderTotal += 2;
  }
  for (let y = 0; y < h; y += 4) {
    if (gray[y * w] > 210) borderBright++;
    if (gray[y * w + (w - 1)] > 210) borderBright++;
    borderTotal += 2;
  }
  const aspect = w / h;
  const isCleanFlatPage = borderTotal > 0 && (borderBright / borderTotal) > 0.85 && aspect > 0.55 && aspect < 0.90;

  if (isCleanFlatPage) {
    const fullCorners = [
      { x: 0, y: 0 },
      { x: w - 1, y: 0 },
      { x: w - 1, y: h - 1 },
      { x: 0, y: h - 1 }
    ];
    const warped = warpImageDataPerspective(srcImageData, fullCorners, WARPED_WIDTH, WARPED_HEIGHT);
    return {
      imageData: warped || srcImageData,
      flattenMethod: 'flat_page',
      hasFiducials: false,
      needsManualCorners: false,
      fiducialCount: fidCount
    };
  }

  // Bước 4: Không tìm được 4 ô định vị và cũng không dò được mép giấy -> yêu cầu người dùng kéo 4 góc
  return {
    imageData: null,
    flattenMethod: 'manual_required',
    hasFiducials: false,
    needsManualCorners: true,
    fiducialCount: fidCount
  };
}

// ============================================================================
// 2. DÒ Ô TRÒN / Ô OVAL THUẦN JAVASCRIPT (PURE JS BUBBLE DETECTOR)
// ============================================================================

/**
 * Dò toàn bộ các ô tròn và ô oval trên ảnh đã căn phẳng (1000x1414).
 * Trả về mảng các ô { x, y, r, rx, ry, circularity } chuẩn hóa [0..1].
 */
export function detectBubblesFromImageData(imageData) {
  const { data, width: w, height: h } = imageData;
  const imgArea = w * h;
  const gray = rgbaToGray(data, w, h);
  const bin = adaptiveThresholdBinary(gray, w, h, 14, 0.86, 12, 195);

  const visited = new Uint8Array(imgArea);
  const stack = new Int32Array(imgArea);

  const minDim = Math.max(9, Math.round(w * 0.011));
  const maxDim = Math.round(w * 0.036);
  const rawCandidates = [];

  for (let y = 2; y < h - 2; y++) {
    const rowOff = y * w;
    for (let x = 2; x < w - 2; x++) {
      const startIdx = rowOff + x;
      if (!bin[startIdx] || visited[startIdx]) continue;

      let sp = 0;
      stack[sp++] = startIdx;
      visited[startIdx] = 1;

      let area = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      let sumX = 0, sumY = 0;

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

        // 8-connectivity để nối vòng tròn nét mảnh không bị đứt
        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= h) continue;
          const nRow = ny * w;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            if (nx < 0 || nx >= w) continue;
            const nIdx = nRow + nx;
            if (bin[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              stack[sp++] = nIdx;
            }
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < minDim || bh < minDim || bw > maxDim || bh > maxDim) continue;

      // Chấp nhận cả ô tròn (aspect ~1.0) và ô oval (aspect >= 0.56)
      const aspect = Math.min(bw, bh) / Math.max(bw, bh);
      if (aspect < 0.56) continue;

      const bboxArea = bw * bh;
      const fillRatio = area / bboxArea;
      // Vòng tròn rỗng (viền) có fillRatio ~ 0.14..0.55; ô tô đặc ~ 0.60..0.85
      // Loại bỏ hình vuông đặc (fillRatio > 0.88) như dấu định vị góc
      if (fillRatio < 0.12 || fillRatio > 0.88) continue;

      // Bỏ qua 4 ô vuông định vị nằm sát 4 góc ảnh
      const cxPx = (minX + maxX) / 2;
      const cyPx = (minY + maxY) / 2;
      const nx = cxPx / w;
      const ny = cyPx / h;
      const nearCorner =
        (nx < 0.055 && ny < 0.055) ||
        (nx > 0.945 && ny < 0.055) ||
        (nx < 0.055 && ny > 0.945) ||
        (nx > 0.945 && ny > 0.945);
      if (nearCorner) continue;

      // Kiểm tra tính đối xứng tâm (centroid phải gần tâm bbox)
      const meanX = sumX / area;
      const meanY = sumY / area;
      if (Math.abs(meanX - cxPx) > bw * 0.22 || Math.abs(meanY - cyPx) > bh * 0.22) continue;

      // Kiểm tra độ tròn / oval bằng cách lấy mẫu 12 góc trên chu vi elip
      const rxPx = bw / 2;
      const ryPx = bh / 2;
      let ringHits = 0;
      const samples = 12;
      for (let k = 0; k < samples; k++) {
        const ang = (k * Math.PI * 2) / samples;
        const ex = Math.round(cxPx + Math.cos(ang) * (rxPx - 0.8));
        const ey = Math.round(cyPx + Math.sin(ang) * (ryPx - 0.8));
        let hit = false;
        for (let oy = -2; oy <= 2 && !hit; oy++) {
          const sy = ey + oy;
          if (sy < 0 || sy >= h) continue;
          for (let ox = -2; ox <= 2; ox++) {
            const sx = ex + ox;
            if (sx >= 0 && sx < w && bin[sy * w + sx]) {
              hit = true;
              break;
            }
          }
        }
        if (hit) ringHits++;
      }
      const ringScore = ringHits / samples;
      if (ringScore < 0.72) continue;

      // Loại bỏ hình chữ nhật/ô vuông bằng cách kiểm tra 4 góc bbox không chứa nét đen
      // (trên elip, khoảng cách góc bbox tới tâm là sqrt(2)*R, luôn nằm ngoài vòng tròn)
      let cornerDark = 0;
      const cornerCoords = [
        [minX, minY],
        [maxX, minY],
        [minX, maxY],
        [maxX, maxY]
      ];
      for (const [kx, ky] of cornerCoords) {
        if (bin[ky * w + kx]) cornerDark++;
      }
      if (cornerDark >= 3 && fillRatio > 0.45) continue;

      rawCandidates.push({
        x: nx,
        y: ny,
        r: ((rxPx + ryPx) / 2) / w,
        rx: rxPx / w,
        ry: ryPx / h,
        ringScore,
        aspect
      });
    }
  }

  // Khử trùng lặp (nếu chữ cái bên trong hoặc vòng đồng tâm tạo 2 ứng viên gần nhau -> giữ vòng lớn/tròn hơn)
  rawCandidates.sort((a, b) => b.r - a.r || b.ringScore - a.ringScore);
  const deduped = [];
  for (const c of rawCandidates) {
    const dup = deduped.some((kept) => {
      const dx = (kept.x - c.x) * w;
      const dy = (kept.y - c.y) * h;
      return Math.hypot(dx, dy) < Math.max(kept.r, c.r) * w * 1.15;
    });
    if (!dup) deduped.push(c);
  }

  // Lọc theo bán kính trung vị để loại bỏ chữ cái 'O' hoặc ký hiệu nhiễu quá nhỏ/quá lớn
  if (deduped.length >= 12) {
    const sortedR = deduped.map((b) => b.r).sort((a, b) => a - b);
    const medR = sortedR[(sortedR.length * 0.5) | 0];
    return deduped.filter((b) => b.r >= medR * 0.62 && b.r <= medR * 1.55);
  }
  return deduped;
}

// ============================================================================
// 3. GOM HÀNG/CỘT, PHÂN CỤM VÙNG & ĐOÁN LOẠI VÙNG (SBD / MÃ ĐỀ / P.I / P.II / P.III)
// ============================================================================

function cluster1D(values, tol) {
  if (values.length === 0) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const groups = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const last = groups[groups.length - 1];
    if (sorted[i] - last[last.length - 1] <= tol) {
      last.push(sorted[i]);
    } else {
      groups.push([sorted[i]]);
    }
  }
  return groups.map((g) => g.reduce((s, v) => s + v, 0) / g.length);
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = (s.length / 2) | 0;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Gom các ô tròn thành các cụm không gian (khối vùng độc lập) bằng BFS láng giềng thích nghi.
 */
function clusterBubblesIntoBlocks(bubbles) {
  if (bubbles.length === 0) return [];
  const medR = median(bubbles.map((b) => b.r)) || 0.0082;
  // Khoảng cách cùng hàng/cột trên phiếu OMR thường <= 3.6 * R (theo trục X) và <= 3.1 * R (theo trục Y trong 1000x1414)
  const maxDx = medR * 5.4;
  const maxDy = (medR * 3.8) / 1.414;

  const visited = new Uint8Array(bubbles.length);
  const clusters = [];

  for (let i = 0; i < bubbles.length; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = 1;
    const comp = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      const b = bubbles[cur];
      comp.push(b);
      for (let j = 0; j < bubbles.length; j++) {
        if (visited[j]) continue;
        const o = bubbles[j];
        if (Math.abs(b.x - o.x) <= maxDx && Math.abs(b.y - o.y) <= maxDy) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }
    if (comp.length >= 4) clusters.push(comp);
  }

  // Tách ngang các khối nằm gần nhau (ví dụ SBD cạnh Mã đề, hoặc các câu Phần III / Phần II liền kề)
  // bằng cách so sánh khoảng cách giữa 2 cột liên tiếp với bước cột cơ sở nội khối.
  const splitClusters = [];
  const colTol = medR * 0.85;
  for (const comp of clusters) {
    const colCenters = cluster1D(comp.map((b) => b.x), colTol);
    if (colCenters.length < 4) {
      splitClusters.push(comp);
      continue;
    }
    const gaps = [];
    for (let c = 0; c < colCenters.length - 1; c++) {
      gaps.push(colCenters[c + 1] - colCenters[c]);
    }
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const basePitch = sortedGaps[Math.floor(sortedGaps.length * 0.35)] || sortedGaps[0];
    const splitAfter = [];
    for (let c = 0; c < gaps.length; c++) {
      if (gaps[c] > basePitch * 1.42) {
        splitAfter.push((colCenters[c] + colCenters[c + 1]) / 2);
      }
    }
    if (splitAfter.length === 0) {
      splitClusters.push(comp);
      continue;
    }
    const buckets = Array.from({ length: splitAfter.length + 1 }, () => []);
    for (const b of comp) {
      let bi = 0;
      while (bi < splitAfter.length && b.x > splitAfter[bi]) bi++;
      buckets[bi].push(b);
    }
    for (const bucket of buckets) {
      if (bucket.length >= 4) splitClusters.push(bucket);
    }
  }
  return splitClusters;
}

/**
 * Phân tích lưới hàng/cột của 1 cụm ô và tách ngang nếu cụm chứa nhiều khối con (ví dụ Phần II gồm nhiều cụm Đ/S).
 */
function analyzeClusterGrid(comp, medR) {
  const rowTol = (medR * 0.85) / 1.414;
  const colTol = medR * 0.85;
  const rowCenters = cluster1D(comp.map((b) => b.y), rowTol);
  const colCenters = cluster1D(comp.map((b) => b.x), colTol);

  const rowCounts = new Array(rowCenters.length).fill(0);
  const grid = new Map();
  for (const b of comp) {
    let bestR = 0, bestRd = Infinity;
    for (let r = 0; r < rowCenters.length; r++) {
      const d = Math.abs(b.y - rowCenters[r]);
      if (d < bestRd) { bestRd = d; bestR = r; }
    }
    let bestC = 0, bestCd = Infinity;
    for (let c = 0; c < colCenters.length; c++) {
      const d = Math.abs(b.x - colCenters[c]);
      if (d < bestCd) { bestCd = d; bestC = c; }
    }
    rowCounts[bestR]++;
    grid.set(`${bestR}_${bestC}`, b);
  }

  const minX = Math.min(...comp.map((b) => b.x));
  const maxX = Math.max(...comp.map((b) => b.x));
  const minY = Math.min(...comp.map((b) => b.y));
  const maxY = Math.max(...comp.map((b) => b.y));

  return {
    bubbles: comp,
    rowCenters,
    colCenters,
    rowCounts,
    grid,
    rows: rowCenters.length,
    cols: colCenters.length,
    minX,
    maxX,
    minY,
    maxY,
    w: maxX - minX,
    h: maxY - minY
  };
}

/**
 * Phân loại 1 cụm đã phân tích lưới thành { type, section, uncertain, reason }.
 */
function classifyGridCluster(g, allClusters) {
  const { rows, cols, rowCounts, minY } = g;

  // 1) Phần III (Trả lời ngắn): 12 hàng (dấu '-', ',' ở 2 hàng đầu + 0..9 ở 10 hàng sau), 4 cột
  if (rows === 12 && cols >= 3 && cols <= 5) {
    const topSparse = rowCounts[0] <= 2 && rowCounts[1] <= 3 && rowCounts.slice(2).every((c) => c >= cols - 1);
    return {
      type: 'short_answer_grid',
      section: 'part3',
      uncertain: !topSparse,
      reason: topSparse ? '12 hàng có ký tự dấu "-" và ","' : '12 hàng dạng trả lời ngắn (vui lòng kiểm tra lại)'
    };
  }

  // 2) Phần II (Đúng/Sai): 4 hàng (a, b, c, d), số cột chẵn (2, 4, 6, 8...)
  if (rows === 4 && cols >= 2 && cols % 2 === 0) {
    const uniform4 = rowCounts.every((c) => c >= cols - 1);
    return {
      type: 'true_false_cluster',
      section: 'part2',
      uncertain: !uniform4,
      reason: 'Cụm 4 ý (a–d) × 2 cột Đúng/Sai'
    };
  }

  // 3) Lưới 10 hàng: phân biệt SBD / Mã đề vs Khối Phần I (10 câu × 4 lựa chọn ABCD)
  if (rows === 10) {
    // Nếu nằm ở phần trên cùng (y < 0.36) và số cột >= 5 -> chắc chắn SBD
    if (cols >= 5 && minY < 0.36) {
      return { type: 'vertical_digits', section: 'sbd', uncertain: false, reason: `Lưới số 0-9 (${cols} cột)` };
    }
    // Nếu nằm ở phần trên cùng (y < 0.36) và số cột 2..3 -> chắc chắn Mã đề
    if (cols >= 2 && cols <= 3 && minY < 0.36) {
      return { type: 'vertical_digits', section: 'examCode', uncertain: false, reason: `Lưới số 0-9 (${cols} cột)` };
    }
    // Nếu 4 cột -> kiểm tra xem có nằm cùng hàng ngang với các khối 10x4 khác không (Phần I THPT 2025 có 4 khối 10x4!)
    if (cols === 4) {
      const sibling4ColBlocks = allClusters.filter(
        (other) => other !== g && other.cols === 4 && Math.abs(other.minY - minY) < 0.08
      );
      if (sibling4ColBlocks.length >= 1 || minY >= 0.28) {
        return { type: 'mcq_grid', section: 'part1', uncertain: false, reason: 'Khối 10 câu × 4 lựa chọn ABCD' };
      }
      // 4 cột nằm đơn lẻ ở góc trên -> có thể là Mã đề 4 chữ số
      return { type: 'vertical_digits', section: 'examCode', uncertain: true, reason: 'Lưới 10×4 ở đầu trang — vui lòng xác nhận là SBD, Mã đề hay Phần I' };
    }
  }

  // 4) Phần I (MCQ ABCD): 4 cột (hoặc 4*k cột) với số hàng >= 5
  if (cols === 4 && rows >= 5) {
    return { type: 'mcq_grid', section: 'part1', uncertain: false, reason: `${rows} câu × 4 lựa chọn ABCD` };
  }

  // 5) Các trường hợp khác -> đoán gần nhất và đánh dấu uncertain = true (tô vàng)
  if (rows === 10 && cols >= 2) {
    return {
      type: 'vertical_digits',
      section: cols >= 5 ? 'sbd' : 'examCode',
      uncertain: true,
      reason: `Lưới ${rows}×${cols} chưa xác định rõ phần — vui lòng chọn loại vùng phù hợp`
    };
  }
  return {
    type: 'mcq_grid',
    section: 'part1',
    uncertain: true,
    reason: `Cụm ${rows}×${cols} cần xác nhận loại vùng trước khi lưu`
  };
}

/**
 * Chuyển đổi danh sách cụm đã phân loại thành danh sách vùng chuẩn cho TemplateBuilder
 * kèm mảng `bubbles` có tọa độ chính xác và đánh số câu theo thứ tự đọc.
 */
export function buildDetectedRegionsFromBubbles(bubbles) {
  if (!bubbles || bubbles.length === 0) return [];
  const medR = median(bubbles.map((b) => b.r)) || 0.0082;
  const rawClusters = clusterBubblesIntoBlocks(bubbles);
  const analyzed = rawClusters.map((c) => analyzeClusterGrid(c, medR));

  // Phân loại từng cụm
  const classified = analyzed.map((g) => ({
    ...g,
    ...classifyGridCluster(g, analyzed)
  }));

  // Sắp xếp theo thứ tự đọc: ưu tiên hàng (nhóm theo dải Y ~ 0.08) rồi từ trái sang phải
  const sortReadingOrder = (list) =>
    [...list].sort((a, b) => {
      if (Math.abs(a.minY - b.minY) > 0.07) return a.minY - b.minY;
      return a.minX - b.minX;
    });

  const regions = [];
  let p1Cursor = 1;
  let p2Cursor = 1;
  let p3Cursor = 1;

  // Sắp xếp từng nhóm section riêng để đánh số câu chuẩn thứ tự đọc
  const ordered = [
    ...sortReadingOrder(classified.filter((c) => c.section === 'sbd')),
    ...sortReadingOrder(classified.filter((c) => c.section === 'examCode')),
    ...sortReadingOrder(classified.filter((c) => c.section === 'part1')),
    ...sortReadingOrder(classified.filter((c) => c.section === 'part2')),
    ...sortReadingOrder(classified.filter((c) => c.section === 'part3'))
  ];

  const digits = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const p3Rows = ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const mcqOpts = ['A', 'B', 'C', 'D', 'E', 'F'];
  const tfSubs = ['a', 'b', 'c', 'd'];

  ordered.forEach((g, idx) => {
    let startQuestion = 1;
    let questionCount = 1;
    const regionBubbles = [];

    if (g.section === 'sbd' || g.section === 'examCode') {
      for (let c = 0; c < g.cols; c++) {
        for (let r = 0; r < g.rows; r++) {
          const b = g.grid.get(`${r}_${c}`);
          if (!b) continue;
          const val = digits[r] ?? String(r);
          regionBubbles.push({
            id: `${g.section}_c${c}_${val}`,
            section: g.section,
            question: null,
            subItem: c,
            value: val,
            x: Number(b.x.toFixed(5)),
            y: Number(b.y.toFixed(5)),
            r: Number(b.r.toFixed(5))
          });
        }
      }
    } else if (g.section === 'part1') {
      startQuestion = p1Cursor;
      questionCount = g.rows;
      for (let r = 0; r < g.rows; r++) {
        const qNum = startQuestion + r;
        for (let c = 0; c < g.cols; c++) {
          const b = g.grid.get(`${r}_${c}`);
          if (!b) continue;
          const val = mcqOpts[c] || String(c + 1);
          regionBubbles.push({
            id: `part1_q${qNum}_${val}`,
            section: 'part1',
            question: qNum,
            subItem: null,
            value: val,
            x: Number(b.x.toFixed(5)),
            y: Number(b.y.toFixed(5)),
            r: Number(b.r.toFixed(5))
          });
        }
      }
      p1Cursor += g.rows;
    } else if (g.section === 'part2') {
      startQuestion = p2Cursor;
      questionCount = Math.max(1, Math.floor(g.cols / 2));
      for (let qIdx = 0; qIdx < questionCount; qIdx++) {
        const qNum = startQuestion + qIdx;
        for (let r = 0; r < Math.min(g.rows, 4); r++) {
          const sub = tfSubs[r] || String.fromCharCode(97 + r);
          const bTrue = g.grid.get(`${r}_${qIdx * 2}`);
          const bFalse = g.grid.get(`${r}_${qIdx * 2 + 1}`);
          if (bTrue) {
            regionBubbles.push({
              id: `part2_q${qNum}_${sub}_D`,
              section: 'part2',
              question: qNum,
              subItem: sub,
              value: 'Đ',
              x: Number(bTrue.x.toFixed(5)),
              y: Number(bTrue.y.toFixed(5)),
              r: Number(bTrue.r.toFixed(5))
            });
          }
          if (bFalse) {
            regionBubbles.push({
              id: `part2_q${qNum}_${sub}_S`,
              section: 'part2',
              question: qNum,
              subItem: sub,
              value: 'S',
              x: Number(bFalse.x.toFixed(5)),
              y: Number(bFalse.y.toFixed(5)),
              r: Number(bFalse.r.toFixed(5))
            });
          }
        }
      }
      p2Cursor += questionCount;
    } else if (g.section === 'part3') {
      startQuestion = p3Cursor;
      questionCount = 1;
      const qNum = startQuestion;
      for (let r = 0; r < g.rows; r++) {
        const val = p3Rows[r] ?? String(r);
        for (let c = 0; c < g.cols; c++) {
          const b = g.grid.get(`${r}_${c}`);
          if (!b) continue;
          regionBubbles.push({
            id: `part3_q${qNum}_c${c}_${val}`,
            section: 'part3',
            question: qNum,
            subItem: c,
            value: val,
            x: Number(b.x.toFixed(5)),
            y: Number(b.y.toFixed(5)),
            r: Number(b.r.toFixed(5))
          });
        }
      }
      p3Cursor += 1;
    }

    regions.push({
      id: `auto_reg_${idx + 1}_${Date.now().toString(36).slice(-3)}`,
      type: g.type,
      section: g.section,
      label: `${({ sbd: 'Số báo danh', examCode: 'Mã đề', part1: 'Phần I', part2: 'Phần II', part3: 'Phần III' }[g.section] || g.section)} #${idx + 1}`,
      x: Number(clamp01(g.minX).toFixed(4)),
      y: Number(clamp01(g.minY).toFixed(4)),
      w: Number(Math.max(0.02, g.w).toFixed(4)),
      h: Number(Math.max(0.02, g.h).toFixed(4)),
      rows: g.rows,
      cols: g.cols,
      startQuestion,
      questionCount,
      radius: Number(medR.toFixed(4)),
      uncertain: Boolean(g.uncertain),
      reason: g.reason || '',
      bubbles: regionBubbles
    });
  });

  return regions;
}

/**
 * Pipeline đầy đủ: nhận ImageData (bất kỳ kích thước) -> căn phẳng -> dò ô -> phân vùng & đánh số.
 */
export function autoDetectTemplateFromImageData(srcImageData) {
  const flat = autoFlattenImageData(srcImageData);
  if (flat.needsManualCorners || !flat.imageData) {
    return {
      ok: false,
      needsManualCorners: true,
      hasFiducials: false,
      fiducialCount: flat.fiducialCount,
      flattenMethod: flat.flattenMethod,
      regions: [],
      bubbles: []
    };
  }

  const bubbles = detectBubblesFromImageData(flat.imageData);
  const regions = buildDetectedRegionsFromBubbles(bubbles);

  return {
    ok: true,
    needsManualCorners: false,
    hasFiducials: flat.hasFiducials,
    fiducialCount: flat.fiducialCount,
    flattenMethod: flat.flattenMethod,
    flattenedImageData: flat.imageData,
    regions,
    bubbles
  };
}
