/**
 * js/omr-engine.js
 * Lõi xử lý ảnh OMR chạy hoàn toàn trên trình duyệt bằng OpenCV.js:
 * 1. Tải bất đồng bộ OpenCV.js có báo cáo tiến trình
 * 2. Nhận diện 4 ô vuông định vị góc -> tự xoay chiều (90°/180°) -> warpPerspective 1000x1414
 * 3. Đọc fillRatio từng ô tròn -> phân loại Bỏ trống (<0.28) / Tô đúp (<0.12) / Đáp án đậm nhất
 * 4. Hỗ trợ Debug Grid (vẽ toàn bộ khung bao + vòng tròn + live calibration) & chấm lại ảnh đã căn phẳng
 * 5. Xuất ảnh phiếu trả bài cá nhân kèm khung tổng kết điểm số rõ ràng (Họ tên, SBD, Mã đề, Điểm từng phần, Tổng điểm)
 */

import { generateBubbleCoordinates } from './templates.js';

export const WARPED_WIDTH = 1000;
export const WARPED_HEIGHT = 1414;

export const OMR_THRESHOLDS = {
  BLANK_MAX: 0.28,
  DOUBLE_DIFF_MAX: 0.12
};

export const LOCAL_OPENCV_URL = './js/opencv.js';

let cvLoadPromise = null;
let cvReady = false;

export function isOpenCVReady() {
  return cvReady && typeof window.cv !== 'undefined' && typeof window.cv.Mat === 'function';
}

function waitForLocalCvRuntime(onProgress, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Khởi tạo WebAssembly OpenCV.js quá thời gian cho phép.'));
    }, timeoutMs);

    const finish = (cvObj) => {
      clearTimeout(timer);
      if (cvObj && typeof cvObj.Mat === 'function') {
        window.cv = cvObj;
        cvReady = true;
        onProgress({
          percent: 100,
          text: 'OpenCV.js nội bộ đã sẵn sàng (100% Online & Offline)',
          status: 'ready'
        });
        resolve(cvObj);
      } else {
        reject(new Error('Đối tượng OpenCV (window.cv) không hợp lệ sau khi nạp.'));
      }
    };

    const pollIfNeeded = () => {
      if (typeof window.cv !== 'undefined' && typeof window.cv.Mat === 'function') {
        finish(window.cv);
        return true;
      }
      return false;
    };

    if (pollIfNeeded()) return;

    const rawCv = window.cv;
    if (!rawCv) {
      // Một số bản build gán window.cv ngay sau microtask onload
      const pollInterval = setInterval(() => {
        if (typeof window.cv !== 'undefined') {
          clearInterval(pollInterval);
          if (typeof window.cv.Mat === 'function') {
            finish(window.cv);
          } else if (typeof window.cv.then === 'function') {
            window.cv.then(finish).catch((e) => {
              clearTimeout(timer);
              reject(e);
            });
          } else {
            const prev = window.cv['onRuntimeInitialized'];
            window.cv['onRuntimeInitialized'] = () => {
              if (typeof prev === 'function') {
                try { prev(); } catch {}
              }
              finish(window.cv);
            };
          }
        }
      }, 60);
      setTimeout(() => clearInterval(pollInterval), timeoutMs);
      return;
    }

    if (typeof rawCv.then === 'function') {
      rawCv.then(finish).catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
      return;
    }

    const prevCallback = rawCv['onRuntimeInitialized'];
    rawCv['onRuntimeInitialized'] = () => {
      if (typeof prevCallback === 'function') {
        try { prevCallback(); } catch {}
      }
      finish(window.cv);
    };
  });
}

export function loadOpenCV(onProgress = () => {}) {
  if (isOpenCVReady()) {
    onProgress({
      percent: 100,
      text: 'OpenCV.js nội bộ đã sẵn sàng (100% Online & Offline)',
      status: 'ready'
    });
    return Promise.resolve(window.cv);
  }
  if (cvLoadPromise) return cvLoadPromise;

  cvLoadPromise = new Promise((resolve, reject) => {
    let pct = 15;
    onProgress({
      percent: pct,
      text: 'Đang nạp OpenCV.js nội bộ (./js/opencv.js)...',
      status: 'loading'
    });

    const smoothTimer = setInterval(() => {
      if (pct < 82) {
        pct = Math.min(82, pct + 8);
        onProgress({
          percent: pct,
          text: `Đang nạp OpenCV.js nội bộ (${pct}%)...`,
          status: 'loading'
        });
      }
    }, 220);

    const fail = (message) => {
      clearInterval(smoothTimer);
      cvLoadPromise = null;
      onProgress({ percent: 0, text: message, status: 'error' });
      reject(new Error(message));
    };

    const existing = document.querySelector('script[data-opencv-local="true"]');
    if (existing) {
      if (typeof window.cv !== 'undefined') {
        clearInterval(smoothTimer);
        onProgress({ percent: 90, text: 'Đang khởi tạo WebAssembly OpenCV.js...', status: 'loading' });
        waitForLocalCvRuntime(onProgress).then(resolve).catch((err) => fail(err.message));
        return;
      }
      existing.remove();
    }

    try {
      const script = document.createElement('script');
      script.async = true;
      script.defer = true;
      script.src = LOCAL_OPENCV_URL;
      script.dataset.opencvLocal = 'true';

      script.onload = () => {
        try {
          clearInterval(smoothTimer);
          onProgress({ percent: 90, text: 'Đang khởi tạo WebAssembly OpenCV.js...', status: 'loading' });
          waitForLocalCvRuntime(onProgress).then(resolve).catch((err) => fail(err?.message || 'Lỗi khởi tạo OpenCV.js'));
        } catch (onloadErr) {
          fail(onloadErr?.message || 'Lỗi bộ nhớ khi khởi tạo OpenCV.js trên thiết bị.');
        }
      };

      script.onerror = () => {
        try { script.remove(); } catch {}
        fail('Không tìm thấy file ./js/opencv.js trong thư mục dự án. Hãy đặt file opencv.js vào thư mục js/ rồi bấm "Thử tải lại".');
      };

      document.head.appendChild(script);
    } catch (injectErr) {
      fail(injectErr?.message || 'Không thể nạp thẻ script OpenCV.js.');
    }
  });

  return cvLoadPromise;
}

export function retryLoadOpenCV(onProgress = () => {}) {
  if (!isOpenCVReady()) {
    cvLoadPromise = null;
    const old = document.querySelector('script[data-opencv-local="true"]');
    if (old) old.remove();
  }
  return loadOpenCV(onProgress);
}

// ============================================================================
// 1. NHẬN DIỆN 4 Ô VUÔNG ĐỊNH VỊ, TỰ XOAY CHIỀU & CĂN PHẲNG 1000 x 1414
// ============================================================================

function orderQuadPoints(pts) {
  const sumSorted = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const diffSorted = [...pts].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [sumSorted[0], diffSorted[0], sumSorted[3], diffSorted[3]];
}

export function detectFiducialCorners(srcMat) {
  const cv = window.cv;
  const w = srcMat.cols;
  const h = srcMat.rows;
  const imgArea = w * h;

  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const thresh = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  try {
    cv.cvtColor(srcMat, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);

    let blockSize = Math.round(Math.min(w, h) * 0.035);
    if (blockSize < 11) blockSize = 11;
    if (blockSize % 2 === 0) blockSize += 1;

    cv.adaptiveThreshold(blurred, thresh, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, blockSize, 10);
    cv.findContours(thresh, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const minArea = imgArea * 0.00012;
    const maxArea = imgArea * 0.015;
    const candidates = [];

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < minArea || area > maxArea) {
        cnt.delete();
        continue;
      }

      const rect = cv.boundingRect(cnt);
      const aspect = rect.width / Math.max(1, rect.height);
      const extent = area / Math.max(1, rect.width * rect.height);

      if (aspect >= 0.65 && aspect <= 1.45 && extent >= 0.62) {
        const cx = rect.x + rect.width / 2;
        const cy = rect.y + rect.height / 2;
        const inLeft = cx < w * 0.35;
        const inRight = cx > w * 0.65;
        const inTop = cy < h * 0.35;
        const inBottom = cy > h * 0.65;

        if ((inLeft || inRight) && (inTop || inBottom)) {
          candidates.push({
            x: cx,
            y: cy,
            area,
            extent,
            quadrant: `${inTop ? 'T' : 'B'}${inLeft ? 'L' : 'R'}`
          });
        }
      }
      cnt.delete();
    }

    const targetCorner = {
      TL: { x: 0, y: 0 },
      TR: { x: w, y: 0 },
      BR: { x: w, y: h },
      BL: { x: 0, y: h }
    };

    const picked = {};
    for (const q of ['TL', 'TR', 'BR', 'BL']) {
      const list = candidates.filter((c) => c.quadrant === q);
      if (list.length === 0) continue;
      list.sort((a, b) => {
        const distA = Math.hypot(a.x - targetCorner[q].x, a.y - targetCorner[q].y);
        const distB = Math.hypot(b.x - targetCorner[q].x, b.y - targetCorner[q].y);
        return distA / (0.6 + a.extent) - distB / (0.6 + b.extent);
      });
      picked[q] = list[0];
    }

    if (picked.TL && picked.TR && picked.BR && picked.BL) {
      const ordered = orderQuadPoints([picked.TL, picked.TR, picked.BR, picked.BL]);
      const topW = Math.hypot(ordered[1].x - ordered[0].x, ordered[1].y - ordered[0].y);
      const botW = Math.hypot(ordered[2].x - ordered[3].x, ordered[2].y - ordered[3].y);
      const leftH = Math.hypot(ordered[3].x - ordered[0].x, ordered[3].y - ordered[0].y);
      const rightH = Math.hypot(ordered[2].x - ordered[1].x, ordered[2].y - ordered[1].y);

      const estArea = ((topW + botW) / 2) * ((leftH + rightH) / 2);
      if (estArea >= imgArea * 0.22) {
        return {
          found: true,
          corners: ordered.map((p) => ({ x: p.x, y: p.y })),
          candidatesCount: candidates.length
        };
      }
    }

    return { found: false, corners: null, candidatesCount: candidates.length };
  } finally {
    gray.delete();
    blurred.delete();
    thresh.delete();
    contours.delete();
    hierarchy.delete();
  }
}

function warpToStandardSheet(srcMat, corners) {
  const cv = window.cv;
  const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    corners[0].x, corners[0].y,
    corners[1].x, corners[1].y,
    corners[2].x, corners[2].y,
    corners[3].x, corners[3].y
  ]);
  const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0,
    WARPED_WIDTH, 0,
    WARPED_WIDTH, WARPED_HEIGHT,
    0, WARPED_HEIGHT
  ]);

  const M = cv.getPerspectiveTransform(srcTri, dstTri);
  const warped = new cv.Mat();
  cv.warpPerspective(
    srcMat,
    warped,
    M,
    new cv.Size(WARPED_WIDTH, WARPED_HEIGHT),
    cv.INTER_LINEAR,
    cv.BORDER_CONSTANT,
    new cv.Scalar(255, 255, 255, 255)
  );

  srcTri.delete();
  dstTri.delete();
  M.delete();
  return warped;
}

function computeOrientationScore(binaryInvMat, template) {
  const cv = window.cv;
  const sbd = template.sections.sbd;
  const code = template.sections.examCode;
  if (!sbd || !code) return 0;

  const sampleRegionDensity = (x0, y0, x1, y1) => {
    const rx = Math.max(0, Math.min(WARPED_WIDTH - 2, Math.round(x0 * WARPED_WIDTH)));
    const ry = Math.max(0, Math.min(WARPED_HEIGHT - 2, Math.round(y0 * WARPED_HEIGHT)));
    const rw = Math.max(2, Math.min(WARPED_WIDTH - rx, Math.round((x1 - x0) * WARPED_WIDTH)));
    const rh = Math.max(2, Math.min(WARPED_HEIGHT - ry, Math.round((y1 - y0) * WARPED_HEIGHT)));
    const roi = binaryInvMat.roi(new cv.Rect(rx, ry, rw, rh));
    const nonZero = cv.countNonZero(roi);
    roi.delete();
    return nonZero / (rw * rh);
  };

  const sbdDensity = sampleRegionDensity(
    Math.max(0, sbd.xStart - 0.02),
    Math.max(0, sbd.yStart - 0.02),
    Math.min(1, code.xEnd + 0.02),
    Math.min(1, code.yEnd + 0.02)
  );
  const headerEmptyScore = 1 - sampleRegionDensity(0.08, 0.04, 0.55, 0.10);

  const p1Blocks = template.sections.part1?.blocks || [];
  let p1Density = 0;
  if (p1Blocks.length > 0) {
    const minX = Math.min(...p1Blocks.map((b) => b.xStart));
    const maxX = Math.max(...p1Blocks.map((b) => b.xEnd));
    const minY = Math.min(...p1Blocks.map((b) => b.yStart));
    const maxY = Math.max(...p1Blocks.map((b) => b.yEnd));
    p1Density = sampleRegionDensity(minX, minY, maxX, maxY);
  }

  return sbdDensity * 1.6 + p1Density * 1.0 + headerEmptyScore * 0.25;
}

function buildBinaryInv(rgbaMat) {
  const cv = window.cv;
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const binInv = new cv.Mat();

  cv.cvtColor(rgbaMat, gray, cv.COLOR_RGBA2GRAY);
  cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
  cv.adaptiveThreshold(blurred, binInv, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, 25, 12);

  gray.delete();
  blurred.delete();
  return binInv;
}

function rectifyAndOrientSheet(srcMat, template) {
  const cv = window.cv;
  let working = srcMat.clone();
  let rotatedDegrees = 0;

  if (working.cols > working.rows) {
    const rotated = new cv.Mat();
    cv.rotate(working, rotated, cv.ROTATE_90_CLOCKWISE);
    working.delete();
    working = rotated;
    rotatedDegrees = 90;
  }

  const detection = detectFiducialCorners(working);
  let warped = null;
  let usedFallbackFullFrame = false;

  if (detection.found && detection.corners) {
    const [tl, tr, br, bl] = detection.corners;
    const widthEst = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
    const heightEst = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;

    if (widthEst > heightEst * 1.1) {
      warped = warpToStandardSheet(working, [bl, tl, tr, br]);
      rotatedDegrees = (rotatedDegrees + 90) % 360;
    } else {
      warped = warpToStandardSheet(working, detection.corners);
    }
  } else {
    usedFallbackFullFrame = true;
    warped = new cv.Mat();
    cv.resize(working, warped, new cv.Size(WARPED_WIDTH, WARPED_HEIGHT), 0, 0, cv.INTER_LINEAR);
  }

  working.delete();

  const bin0 = buildBinaryInv(warped);
  const score0 = computeOrientationScore(bin0, template);

  const warped180 = new cv.Mat();
  cv.rotate(warped, warped180, cv.ROTATE_180);
  const bin180 = buildBinaryInv(warped180);
  const score180 = computeOrientationScore(bin180, template);

  let finalWarped = warped;
  let finalBin = bin0;

  if (score180 > score0 * 1.08) {
    warped.delete();
    bin0.delete();
    finalWarped = warped180;
    finalBin = bin180;
    rotatedDegrees = (rotatedDegrees + 180) % 360;
  } else {
    warped180.delete();
    bin180.delete();
  }

  return {
    warpedMat: finalWarped,
    binaryInvMat: finalBin,
    fiducialsFound: !usedFallbackFullFrame,
    rotatedDegrees
  };
}

// ============================================================================
// 2. ĐỌC FILL RATIO & TRÍCH XUẤT ĐÁP ÁN
// ============================================================================

function measureBubbleFillRatio(binaryInvMat, xNorm, yNorm, rNorm) {
  const cv = window.cv;
  const cx = Math.round(xNorm * WARPED_WIDTH);
  const cy = Math.round(yNorm * WARPED_HEIGHT);
  const radius = Math.max(4, Math.round(rNorm * WARPED_WIDTH * 0.78));

  const x0 = Math.max(0, cx - radius);
  const y0 = Math.max(0, cy - radius);
  const x1 = Math.min(WARPED_WIDTH, cx + radius + 1);
  const y1 = Math.min(WARPED_HEIGHT, cy + radius + 1);
  const rw = x1 - x0;
  const rh = y1 - y0;
  if (rw <= 2 || rh <= 2) return 0;

  const roi = binaryInvMat.roi(new cv.Rect(x0, y0, rw, rh));
  const mask = cv.Mat.zeros(rh, rw, cv.CV_8UC1);
  const masked = new cv.Mat();

  cv.circle(mask, new cv.Point(cx - x0, cy - y0), radius, new cv.Scalar(255), -1);
  cv.bitwise_and(roi, roi, masked, mask);

  const filledPixels = cv.countNonZero(masked);
  const totalPixels = Math.max(1, cv.countNonZero(mask));

  roi.delete();
  mask.delete();
  masked.delete();

  return Number((filledPixels / totalPixels).toFixed(4));
}

function classifyBubbleGroup(items) {
  if (!items || items.length === 0) {
    return { status: 'BLANK', value: '', top1: null, top2: null };
  }
  const sorted = [...items].sort((a, b) => b.fillRatio - a.fillRatio);
  const top1 = sorted[0];
  const top2 = sorted[1] || { fillRatio: 0, value: '' };

  if (top1.fillRatio < OMR_THRESHOLDS.BLANK_MAX) {
    return { status: 'BLANK', value: '', top1, top2 };
  }
  if (
    top2.fillRatio >= OMR_THRESHOLDS.BLANK_MAX &&
    (top1.fillRatio - top2.fillRatio) < OMR_THRESHOLDS.DOUBLE_DIFF_MAX
  ) {
    return { status: 'DOUBLE', value: '', top1, top2 };
  }
  return { status: 'OK', value: top1.value, top1, top2 };
}

function extractAnswersFromWarped(binaryInvMat, template, calibrationOverride = null) {
  const layout = generateBubbleCoordinates(template, calibrationOverride);

  const measuredBubbles = layout.bubbles.map((b) => ({
    ...b,
    fillRatio: measureBubbleFillRatio(binaryInvMat, b.x, b.y, b.r)
  }));

  const bySec = {};
  for (const b of measuredBubbles) {
    if (!bySec[b.section]) bySec[b.section] = [];
    bySec[b.section].push(b);
  }

  const issues = [];
  const doubleFlags = { part1: {}, part2: {}, part3: {} };

  const sbdCols = template.sections.sbd?.cols || 6;
  let sbdDigits = '';
  let sbdHasIssue = false;
  for (let col = 0; col < sbdCols; col++) {
    const colBubbles = (bySec.sbd || []).filter((b) => b.subItem === col);
    const res = classifyBubbleGroup(colBubbles);
    if (res.status === 'OK') sbdDigits += res.value;
    else if (res.status === 'DOUBLE') {
      sbdDigits += '?';
      sbdHasIssue = true;
    } else {
      sbdDigits += '0';
    }
  }
  if (sbdHasIssue) issues.push('Số báo danh có cột bị tô đúp.');

  const codeCols = template.sections.examCode?.cols || 3;
  let examCode = '';
  let codeHasIssue = false;
  for (let col = 0; col < codeCols; col++) {
    const colBubbles = (bySec.examCode || []).filter((b) => b.subItem === col);
    const res = classifyBubbleGroup(colBubbles);
    if (res.status === 'OK') examCode += res.value;
    else {
      codeHasIssue = true;
      examCode += res.status === 'DOUBLE' ? '?' : '';
    }
  }
  if (codeHasIssue) issues.push('Mã đề bị tô đúp hoặc bỏ trống cột.');

  const part1 = {};
  const p1Total = template.sections.part1?.totalQuestions || 0;
  for (let q = 1; q <= p1Total; q++) {
    const rowBubbles = (bySec.part1 || []).filter((b) => b.question === q);
    const res = classifyBubbleGroup(rowBubbles);
    part1[q] = res.value;
    if (res.status === 'DOUBLE') {
      doubleFlags.part1[q] = true;
      issues.push(`Phần I - Câu ${q}: Tô đúp hoặc mờ.`);
    }
  }

  const part2 = {};
  const p2Total = template.sections.part2?.totalQuestions || 0;
  const subs = template.sections.part2?.subItems || ['a', 'b', 'c', 'd'];
  for (let q = 1; q <= p2Total; q++) {
    part2[q] = {};
    for (const sub of subs) {
      const pair = (bySec.part2 || []).filter((b) => b.question === q && b.subItem === sub);
      const res = classifyBubbleGroup(pair);
      part2[q][sub] = res.value;
      if (res.status === 'DOUBLE') {
        doubleFlags.part2[`${q}_${sub}`] = true;
        issues.push(`Phần II - Câu ${q}${sub}: Tô đúp Đúng & Sai.`);
      }
    }
  }

  const part3 = {};
  const part3Cols = {};
  const p3Total = template.sections.part3?.totalQuestions || 0;
  const colsPerQ = template.sections.part3?.colsPerQuestion || 4;
  for (let q = 1; q <= p3Total; q++) {
    const colValues = [];
    let qDouble = false;
    for (let col = 0; col < colsPerQ; col++) {
      const colBubbles = (bySec.part3 || []).filter((b) => b.question === q && b.subItem === col);
      const res = classifyBubbleGroup(colBubbles);
      if (res.status === 'DOUBLE') {
        qDouble = true;
        colValues.push('');
      } else {
        colValues.push(res.value);
      }
    }
    part3Cols[q] = colValues;
    part3[q] = colValues.join('');
    if (qDouble) {
      doubleFlags.part3[q] = true;
      issues.push(`Phần III - Câu ${q}: Có cột bị tô đúp.`);
    }
  }

  return { sbd: sbdDigits, examCode, answers: { part1, part2, part3 }, part3Cols, doubleFlags, issues };
}

export async function processSheetImage(sourceEl, template, calibrationOverride = null) {
  if (!isOpenCVReady()) await loadOpenCV();
  const cv = window.cv;

  const srcW = sourceEl.naturalWidth || sourceEl.videoWidth || sourceEl.width;
  const srcH = sourceEl.naturalHeight || sourceEl.videoHeight || sourceEl.height;
  const maxDim = 1800;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));

  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = Math.max(1, Math.round(srcW * scale));
  tempCanvas.height = Math.max(1, Math.round(srcH * scale));
  tempCanvas.getContext('2d').drawImage(sourceEl, 0, 0, tempCanvas.width, tempCanvas.height);

  const srcMat = cv.imread(tempCanvas);
  const { warpedMat, binaryInvMat, fiducialsFound, rotatedDegrees } = rectifyAndOrientSheet(srcMat, template);
  srcMat.delete();

  const extracted = extractAnswersFromWarped(binaryInvMat, template, calibrationOverride);
  binaryInvMat.delete();

  const outCanvas = document.createElement('canvas');
  outCanvas.width = WARPED_WIDTH;
  outCanvas.height = WARPED_HEIGHT;
  cv.imshow(outCanvas, warpedMat);
  warpedMat.delete();

  const warpedDataUrl = outCanvas.toDataURL('image/jpeg', 0.85);
  const issues = [...extracted.issues];
  if (!fiducialsFound) {
    issues.unshift('Không nhận diện đủ 4 dấu định vị góc (đã dùng ảnh gốc, hãy kiểm tra kỹ vị trí ô).');
  }

  return {
    warpedDataUrl,
    fiducialsFound,
    rotatedDegrees,
    sbd: extracted.sbd,
    examCode: extracted.examCode,
    answers: extracted.answers,
    part3Cols: extracted.part3Cols,
    doubleFlags: extracted.doubleFlags,
    issues
  };
}

export async function reprocessWarpedImage(imgEl, template, calibrationOverride = null) {
  if (!isOpenCVReady()) await loadOpenCV();
  const cv = window.cv;

  const canvas = document.createElement('canvas');
  canvas.width = WARPED_WIDTH;
  canvas.height = WARPED_HEIGHT;
  canvas.getContext('2d').drawImage(imgEl, 0, 0, WARPED_WIDTH, WARPED_HEIGHT);

  const mat = cv.imread(canvas);
  const binInv = buildBinaryInv(mat);
  mat.delete();

  const extracted = extractAnswersFromWarped(binInv, template, calibrationOverride);
  binInv.delete();
  return extracted;
}

// ============================================================================
// 3. CAMERA 4-CORNER DETECTION
// ============================================================================

export function detectCornersOnVideoFrame(videoEl, sampleCanvas) {
  if (!isOpenCVReady() || !videoEl.videoWidth || !videoEl.videoHeight) {
    return { found: false, corners: null };
  }
  const cv = window.cv;
  const targetW = 480;
  const targetH = Math.round((videoEl.videoHeight / videoEl.videoWidth) * targetW);
  if (sampleCanvas.width !== targetW || sampleCanvas.height !== targetH) {
    sampleCanvas.width = targetW;
    sampleCanvas.height = targetH;
  }

  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(videoEl, 0, 0, targetW, targetH);

  const mat = cv.imread(sampleCanvas);
  const res = detectFiducialCorners(mat);
  mat.delete();

  if (!res.found || !res.corners) return { found: false, corners: null };
  return {
    found: true,
    corners: res.corners.map((p) => ({ x: p.x / targetW, y: p.y / targetH }))
  };
}

export function maxCornerDrift(cornersA, cornersB) {
  if (!cornersA || !cornersB || cornersA.length !== 4 || cornersB.length !== 4) return 1;
  let maxD = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(cornersA[i].x - cornersB[i].x, cornersA[i].y - cornersB[i].y);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

// ============================================================================
// 4. VẼ VÒNG TRÒN KẾT QUẢ, LƯỚI DEBUG GRID & XUẤT PHIẾU TRẢ BÀI CÁ NHÂN
// ============================================================================

const DEBUG_SECTION_COLORS = {
  sbd: '#0284c7',
  examCode: '#7c3aed',
  part1: '#0d9488',
  part2: '#d97706',
  part3: '#e11d48'
};

export function drawDebugGridLayer(ctx, layout, highlightSection = null) {
  ctx.save();
  for (const [sec, box] of Object.entries(layout.sectionBoxes || {})) {
    const color = DEBUG_SECTION_COLORS[sec] || '#2563eb';
    const isHl = highlightSection === sec;
    const x = box.x0 * WARPED_WIDTH;
    const y = box.y0 * WARPED_HEIGHT;
    const w = (box.x1 - box.x0) * WARPED_WIDTH;
    const h = (box.y1 - box.y0) * WARPED_HEIGHT;

    ctx.strokeStyle = color;
    ctx.lineWidth = isHl ? 3.5 : 2;
    ctx.setLineDash(isHl ? [] : [8, 5]);
    ctx.strokeRect(x, y, w, h);

    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(box.label || sec, x + 4, Math.max(18, y - 6));
  }

  for (const b of layout.bubbles) {
    const color = DEBUG_SECTION_COLORS[b.section] || '#0ea5e9';
    const cx = b.x * WARPED_WIDTH;
    const cy = b.y * WARPED_HEIGHT;
    const r = Math.max(5, b.r * WARPED_WIDTH);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = highlightSection === b.section ? 2.2 : 1.4;
    ctx.stroke();

    ctx.fillStyle = color;
    ctx.fillRect(cx - 1.5, cy - 1.5, 3, 3);
  }
  ctx.restore();
}

export function drawGradedOverlay(
  canvas,
  imgEl,
  template,
  gradedRecord,
  scoringConfig,
  answerKey,
  options = {}
) {
  const { showDebugGrid = false, debugCalibration = null, highlightSection = null } = options;
  const ctx = canvas.getContext('2d');
  canvas.width = WARPED_WIDTH;
  canvas.height = WARPED_HEIGHT;

  ctx.clearRect(0, 0, WARPED_WIDTH, WARPED_HEIGHT);
  if (imgEl) {
    ctx.drawImage(imgEl, 0, 0, WARPED_WIDTH, WARPED_HEIGHT);
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, WARPED_WIDTH, WARPED_HEIGHT);
  }

  const layout = generateBubbleCoordinates(template, debugCalibration);
  if (showDebugGrid) drawDebugGridLayer(ctx, layout, highlightSection);

  const answers = gradedRecord.answers || { part1: {}, part2: {}, part3: {} };
  const doubleFlags = gradedRecord.doubleFlags || { part1: {}, part2: {}, part3: {} };
  const p1Active = scoringConfig?.part1?.activeCount || 0;
  const p2Active = scoringConfig?.part2?.activeCount || 0;
  const p3Active = scoringConfig?.part3?.activeCount || 0;

  const drawCircle = (xNorm, yNorm, rNorm, strokeColor, fillRgba, lineWidth = 3.5) => {
    const cx = xNorm * WARPED_WIDTH;
    const cy = yNorm * WARPED_HEIGHT;
    const r = Math.max(9, rNorm * WARPED_WIDTH * 1.15);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    if (fillRgba) {
      ctx.fillStyle = fillRgba;
      ctx.fill();
    }
    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = strokeColor;
    ctx.stroke();
    ctx.restore();
  };

  for (const b of layout.bySection.part1 || []) {
    if (b.question > p1Active) continue;
    const stu = answers.part1?.[b.question] || '';
    const key = answerKey?.part1?.[b.question] || '';
    const isDouble = Boolean(doubleFlags.part1?.[b.question]);

    if (isDouble) {
      drawCircle(b.x, b.y, b.r, '#f97316', 'rgba(249, 115, 22, 0.16)', 3);
      if (key && b.value === key) drawCircle(b.x, b.y, b.r * 1.25, '#eab308', null, 3.5);
      continue;
    }
    if (stu && b.value === stu) {
      if (key && stu === key) drawCircle(b.x, b.y, b.r, '#16a34a', 'rgba(22, 163, 74, 0.25)', 4);
      else drawCircle(b.x, b.y, b.r, '#dc2626', 'rgba(220, 38, 38, 0.25)', 4);
    } else if (key && b.value === key && stu !== key) {
      drawCircle(b.x, b.y, b.r, '#eab308', 'rgba(234, 179, 8, 0.22)', 4);
    }
  }

  for (const b of layout.bySection.part2 || []) {
    if (b.question > p2Active) continue;
    const stu = answers.part2?.[b.question]?.[b.subItem] || '';
    const key = answerKey?.part2?.[b.question]?.[b.subItem] || '';
    const isDouble = Boolean(doubleFlags.part2?.[`${b.question}_${b.subItem}`]);

    if (isDouble) {
      drawCircle(b.x, b.y, b.r, '#f97316', 'rgba(249, 115, 22, 0.2)', 3);
      if (key && b.value === key) drawCircle(b.x, b.y, b.r * 1.25, '#eab308', null, 3.5);
      continue;
    }
    if (stu && b.value === stu) {
      if (key && stu === key) drawCircle(b.x, b.y, b.r, '#16a34a', 'rgba(22, 163, 74, 0.25)', 4);
      else drawCircle(b.x, b.y, b.r, '#dc2626', 'rgba(220, 38, 38, 0.25)', 4);
    } else if (key && b.value === key && stu !== key) {
      drawCircle(b.x, b.y, b.r, '#eab308', 'rgba(234, 179, 8, 0.22)', 4);
    }
  }

  const p3DetailsMap = new Map((gradedRecord.part3?.details || []).map((d) => [d.question, d]));
  const p3Cols = gradedRecord.part3Cols || {};

  for (const b of layout.bySection.part3 || []) {
    if (b.question > p3Active) continue;
    const colArr = p3Cols[b.question] || ['', '', '', ''];
    const stuChar = colArr[b.subItem] || '';
    const isDouble = Boolean(doubleFlags.part3?.[b.question]);
    const detail = p3DetailsMap.get(b.question);

    if (stuChar && b.value === stuChar) {
      if (isDouble) drawCircle(b.x, b.y, b.r, '#f97316', 'rgba(249, 115, 22, 0.25)', 3.5);
      else if (detail?.isCorrect) drawCircle(b.x, b.y, b.r, '#16a34a', 'rgba(22, 163, 74, 0.25)', 3.5);
      else drawCircle(b.x, b.y, b.r, '#dc2626', 'rgba(220, 38, 38, 0.25)', 3.5);
    }
  }

  const p3Blocks = template.sections.part3?.blocks || [];
  for (const blk of p3Blocks) {
    if (blk.question > p3Active) continue;
    const detail = p3DetailsMap.get(blk.question);
    if (detail && !detail.isCorrect && detail.key) {
      const cx = ((blk.xStart + blk.xEnd) / 2) * WARPED_WIDTH;
      const cy = (blk.yStart - 0.025) * WARPED_HEIGHT;
      ctx.save();
      ctx.fillStyle = '#eab308';
      ctx.fillRect(cx - 42, cy - 16, 84, 24);
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 16px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(detail.key), cx, cy - 4);
      ctx.restore();
    }
  }
}

/**
 * Kết xuất ảnh phiếu trả bài cá nhân (JPEG) có khung tổng kết điểm số rõ ràng ở góc trên cùng:
 * Họ tên, SBD, Mã đề, Điểm từng phần (P.I, P.II, P.III), Tổng điểm
 */
export function renderGradedSheetToBlob(imgEl, template, gradedRecord, scoringConfig, answerKey) {
  return new Promise((resolve) => {
    const offscreen = document.createElement('canvas');
    drawGradedOverlay(offscreen, imgEl, template, gradedRecord, scoringConfig, answerKey);
    const ctx = offscreen.getContext('2d');

    const boxX = 20;
    const boxY = 16;
    const boxW = 640;
    const boxH = 122;

    ctx.save();
    // Khung tổng kết trắng viền xanh thương hiệu, đổ bóng nhẹ
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.strokeStyle = '#0f766e';
    ctx.lineWidth = 3;
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 14);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillRect(boxX, boxY, boxW, boxH);
      ctx.strokeRect(boxX, boxY, boxW, boxH);
    }

    // Dải màu bên phải hiển thị Tổng điểm nổi bật
    const scoreW = 178;
    const scoreX = boxX + boxW - scoreW;
    ctx.fillStyle = '#0f766e';
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(scoreX, boxY, scoreW, boxH, [0, 12, 12, 0]);
      ctx.fill();
    } else {
      ctx.fillRect(scoreX, boxY, scoreW, boxH);
    }

    // Thông tin thí sinh bên trái
    const nameText = `${gradedRecord.studentName || 'Chưa rõ tên'}${gradedRecord.className ? ` (${gradedRecord.className})` : ''}`;
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(nameText.slice(0, 32), boxX + 18, boxY + 34);

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 17px monospace';
    ctx.fillText(`SBD: ${gradedRecord.sbd || '---'}   |   Mã đề: ${gradedRecord.examCode || '---'}`, boxX + 18, boxY + 66);

    const p1 = gradedRecord.part1?.score ?? 0;
    const p2 = gradedRecord.part2?.score ?? 0;
    const p3 = gradedRecord.part3?.score ?? 0;
    ctx.fillStyle = '#475569';
    ctx.font = '600 16px sans-serif';
    ctx.fillText(`P.I: ${p1}đ   •   P.II: ${p2}đ   •   P.III: ${p3}đ`, boxX + 18, boxY + 100);

    // Tổng điểm bên phải
    ctx.fillStyle = '#ccfbf1';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('TỔNG ĐIỂM', scoreX + scoreW / 2, boxY + 32);

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 42px sans-serif';
    ctx.fillText(`${gradedRecord.totalScore}`, scoreX + scoreW / 2, boxY + 82);

    ctx.fillStyle = '#ccfbf1';
    ctx.font = '600 15px sans-serif';
    ctx.fillText(`/ ${gradedRecord.maxScore} điểm`, scoreX + scoreW / 2, boxY + 108);
    ctx.restore();

    offscreen.toBlob((blob) => resolve(blob), 'image/jpeg', 0.9);
  });
}

export function hitTestBubble(xNorm, yNorm, template, scoringConfig, calibrationOverride = null) {
  const layout = generateBubbleCoordinates(template, calibrationOverride);
  const p1Active = scoringConfig?.part1?.activeCount || 0;
  const p2Active = scoringConfig?.part2?.activeCount || 0;
  const p3Active = scoringConfig?.part3?.activeCount || 0;

  let best = null;
  let bestDist = Infinity;

  for (const b of layout.bubbles) {
    if (b.section === 'sbd' || b.section === 'examCode') continue;
    if (b.section === 'part1' && b.question > p1Active) continue;
    if (b.section === 'part2' && b.question > p2Active) continue;
    if (b.section === 'part3' && b.question > p3Active) continue;

    const dx = (b.x - xNorm) * WARPED_WIDTH;
    const dy = (b.y - yNorm) * WARPED_HEIGHT;
    const dist = Math.hypot(dx, dy);
    const hitRadius = Math.max(18, b.r * WARPED_WIDTH * 1.9);

    if (dist <= hitRadius && dist < bestDist) {
      bestDist = dist;
      best = b;
    }
  }
  return best;
}
