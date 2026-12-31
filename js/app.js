/**
 * js/app.js (Phiên bản hoàn thiện + 7 cải tiến)
 * 1. Tương thích header sticky & padding an toàn trên mọi điện thoại
 * 2. Kỳ thi mặc định trống trung tính ('Kỳ thi mới', P.I 40 / P.II 8 / P.III 6)
 * 3. Hộp thoại Sao lưu: Xuất 100% localStorage (.json) & Nạp dữ liệu (chọn Gộp thêm / Ghi đè + báo số lượng khôi phục)
 * 4. Quét phiếu làm đáp án gốc trực tiếp trong Tab Kỳ thi & Đáp án (dùng omr-engine.js)
 * 5. Chế độ 1 mã đề (bỏ qua ô tô mã đề trên phiếu)
 * 6. Xuất gói ảnh phiếu trả bài cá nhân (.zip) định dạng [SBD]_[HoTen]_[Diem]d.jpg kèm khung tổng kết điểm
 * 7. Tự động phát hiện phiên bản mới qua Service Worker & hiển thị banner bấm tải lại
 */

import {
  getTemplate,
  getTemplateList,
  getCustomTemplates,
  saveCustomTemplate,
  deleteCustomTemplate,
  getAllCalibrations,
  getTemplateCalibration,
  saveTemplateCalibration,
  resetTemplateCalibration,
  importTemplatesAndCalibrations,
  DEFAULT_SECTION_CALIBRATION,
  generateBubbleCoordinates
} from './templates.js';

import {
  BUNDLED_VOICES,
  bindBundledAudioUnlock,
  unlockBundledAudio,
  getBundledVoiceProfile,
  preloadBundledVoice,
  speakBundledItems,
  stopBundledSpeech
} from './offline-voice.js';

import {
  createDefaultScoringConfig,
  calculateMaxScore,
  normalizeTrueFalseValue,
  normalizeNumericAnswer,
  gradeExam
} from './scoring.js';

import {
  loadOpenCV,
  retryLoadOpenCV,
  isOpenCVReady,
  processSheetImageWithManualCorners,
  reprocessWarpedImage,
  detectCornersOnVideoFrame,
  detectFiducialCornersPartial,
  maxCornerDrift,
  drawGradedOverlay,
  renderGradedSheetToBlob,
  hitTestBubble
} from './omr-engine.js';
import { processSheetImage } from './grade-client.js';
import { attachBuilderTools } from './builder-tools.js';

import { TemplateBuilderController } from './template-builder.js';
import {
  isWordDocumentFile,
  isPdfFile,
  isJsonFile,
  exportTemplateToPDF,
  exportTemplateToDOCX,
  attachSheetInfoForm,
  exportTemplateToPNG,
  exportTemplateToJSON,
  exportStampedFiducialPDF,
  exportStampedFiducialPNG,
  loadPdfForTemplateImport
} from './template-io.js';
import { readAnswerKeyFile, exportAnswerKeyTemplateXlsx, exportAnswerKeyTemplateDocx, exportAnswerKeyTemplateCsv, exportAnswerKeyTemplateTxt, readRosterFile, exportRosterTemplateXlsx, exportRosterTemplateDocx, exportRosterTemplateCsv, exportRosterTemplateTxt, exportScoresXlsx, exportStatsXlsx, exportScoresTxt } from './excel-key.js';
import { autoDetectTemplateFromImageData } from './template-autodetect.js';

export const APP_VERSION = 'v2.34.13';
export const APP_VERSION_LABEL = 'v2.34.13';
const ONBOARDING_DONE_KEY = 'omr_onboarding_done';
const OPENCV_CACHE_NAME = 'omr-opencv-permanent-v1';
const STORAGE_KEY = 'omr_grader_pwa_state_v1';

const TAB_TITLES = {
  exams: 'Kỳ thi & Đáp án',
  scan: 'Chấm điểm',
  templates: 'Mẫu phiếu',
  scores: 'Bảng điểm'
};

const MAX_RAM_IMAGE_CACHE = 20;
const warpedImageCache = new Map();
const SHEET_IDB_NAME = 'omr_sheet_images_v1';
const SHEET_IDB_STORE = 'sheets';
let sheetDbPromise = null;

function openSheetImageDB() {
  if (sheetDbPromise) return sheetDbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  sheetDbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(SHEET_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SHEET_IDB_STORE)) {
          db.createObjectStore(SHEET_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return sheetDbPromise;
}

function setWarpedRamCache(id, dataUrl) {
  if (!id || !dataUrl) return;
  if (warpedImageCache.has(id)) warpedImageCache.delete(id);
  warpedImageCache.set(id, dataUrl);
  while (warpedImageCache.size > MAX_RAM_IMAGE_CACHE) {
    const oldestKey = warpedImageCache.keys().next().value;
    warpedImageCache.delete(oldestKey);
  }
}

async function persistSheetImage(id, dataUrl) {
  if (!id || !dataUrl) return;
  setWarpedRamCache(id, dataUrl);
  const db = await openSheetImageDB();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(SHEET_IDB_STORE, 'readwrite');
      tx.objectStore(SHEET_IDB_STORE).put(dataUrl, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function getSheetImage(id) {
  if (!id) return null;
  if (warpedImageCache.has(id)) {
    const val = warpedImageCache.get(id);
    setWarpedRamCache(id, val);
    return val;
  }
  const db = await openSheetImageDB();
  if (!db) return null;
  const dataUrl = await new Promise((resolve) => {
    try {
      const tx = db.transaction(SHEET_IDB_STORE, 'readonly');
      const req = tx.objectStore(SHEET_IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  if (dataUrl) setWarpedRamCache(id, dataUrl);
  return dataUrl;
}

async function deleteSheetImage(id) {
  if (!id) return;
  warpedImageCache.delete(id);
  const db = await openSheetImageDB();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(SHEET_IDB_STORE, 'readwrite');
      tx.objectStore(SHEET_IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

let activeScoreFilter = 'all';
let activeScoreClassFilter = '__all__';
let activeScoreSearch = '';
let activeScoreSort = 'default';
let viewerNavIds = [];
let viewerReviewMode = false;
let viewerOpenedFromScores = false;
let viewerSavedScrollY = 0;
let isSwitchingViewer = false;

function isRecordNeedsReview(r) {
  return Boolean(r && (r.needsReview || r.status === 'MISSING_EXAM_CODE'));
}

function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function getVietnameseSortKey(name) {
  const raw = String(name || '').trim();
  if (!raw || raw === '—' || raw === 'Chưa rõ tên' || raw === 'Ngoài danh sách' || raw === 'Ngoài danh sách lớp') {
    return null;
  }
  const parts = raw.split(/\s+/).filter(Boolean);
  const given = parts[parts.length - 1] || raw;
  return `${given} ${raw}`;
}

function sortScoreRecords(list, sortMode) {
  const arr = [...list];
  if (!sortMode || sortMode === 'default') return arr;
  const cmpSbd = (a, b) => {
    const sa = String(a.sbd || '').trim();
    const sb = String(b.sbd || '').trim();
    if (!sa && !sb) return 0;
    if (!sa) return 1;
    if (!sb) return -1;
    return sa.localeCompare(sb, 'vi', { numeric: true });
  };
  if (sortMode === 'sbd_asc') return arr.sort(cmpSbd);
  if (sortMode === 'sbd_desc') return arr.sort((a, b) => {
    const sa = String(a.sbd || '').trim();
    const sb = String(b.sbd || '').trim();
    if (!sa && !sb) return 0;
    if (!sa) return 1;
    if (!sb) return -1;
    return sb.localeCompare(sa, 'vi', { numeric: true });
  });
  if (sortMode === 'name_asc' || sortMode === 'name_desc') {
    const dir = sortMode === 'name_asc' ? 1 : -1;
    return arr.sort((a, b) => {
      const ka = getVietnameseSortKey(a.studentName);
      const kb = getVietnameseSortKey(b.studentName);
      if (!ka && !kb) return cmpSbd(a, b);
      if (!ka) return 1;
      if (!kb) return -1;
      const diff = ka.localeCompare(kb, 'vi', { sensitivity: 'base' });
      return diff !== 0 ? diff * dir : cmpSbd(a, b);
    });
  }
  if (sortMode === 'score_desc') {
    return arr.sort((a, b) => ((Number(b.totalScore) || 0) - (Number(a.totalScore) || 0)) || cmpSbd(a, b));
  }
  if (sortMode === 'score_asc') {
    return arr.sort((a, b) => ((Number(a.totalScore) || 0) - (Number(b.totalScore) || 0)) || cmpSbd(a, b));
  }
  return arr;
}

function normClassKey(cls) {
  return String(cls || '').trim().toLowerCase();
}

// So số báo danh không kể số 0 ở đầu: 1, 01, 000001 là cùng một học sinh
function normSbd(sbd) {
  return String(sbd || '').trim().replace(/^0+(?=.)/, '');
}

// Xóa lớp tạo nhầm: giữ nguyên bài đã chấm và học sinh, chỉ chuyển về "Chưa phân lớp"
function deleteGradeClass(exam, cls) {
  const key = normClassKey(cls);
  const inClass = (x) => normClassKey(x.className) === key;
  const results = (exam.results || []).filter(inClass);
  const students = (exam.roster || []).filter(inClass);
  const detail = results.length || students.length
    ? `\n\n${results.length} bài đã chấm và ${students.length} học sinh trong danh sách sẽ chuyển sang "Chưa phân lớp" (không bị xóa).`
    : '';
  if (!confirm(`Xóa lớp ${cls}?${detail}`)) return;
  exam.classes = (exam.classes || []).filter((c) => normClassKey(c) !== key);
  results.forEach((r) => { r.className = ''; });
  students.forEach((st) => { st.className = ''; });
  if (normClassKey(exam.activeClass) === key) exam.activeClass = '';
  if (normClassKey(activeScoreClassFilter) === key) activeScoreClassFilter = '__all__';
  refreshAllDuplicateWarnings(exam);
  saveState();
  renderAll();
  showToast(`Đã xóa lớp ${cls}.`);
}

function rosterEntryKey(className, sbd) {
  return `${normClassKey(className)}::${String(sbd || '').trim()}`;
}

function getExamClassList(exam) {
  if (!exam) return [];
  const map = new Map();
  const add = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const k = normClassKey(clean);
    if (!map.has(k)) map.set(k, clean);
  };
  (exam.classes || []).forEach(add);
  (exam.roster || []).forEach((st) => add(st.className));
  (exam.results || []).forEach((r) => add(r.className));
  add(exam.activeClass);
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
}

function getClassFilteredResults(exam) {
  const results = exam?.results || [];
  if (activeScoreClassFilter === '__all__') return results;
  if (activeScoreClassFilter === '__unassigned__') {
    return results.filter((r) => !String(r.className || '').trim());
  }
  const target = normClassKey(activeScoreClassFilter);
  return results.filter((r) => normClassKey(r.className) === target);
}

function getActiveScoreClassLabel() {
  if (activeScoreClassFilter === '__all__') return '';
  if (activeScoreClassFilter === '__unassigned__') return 'Chưa phân lớp';
  return activeScoreClassFilter;
}

/** Mã đề giáo viên chọn trước khi chấm ('' = đọc từ phiếu). Phiếu không có ô mã đề mà kỳ thi chỉ có 1 mã thì dùng luôn mã đó. */
function getGradingCode(exam) {
  if (!exam) return '';
  const codes = Object.keys(exam.answerKeys || {});
  if (codes.includes(exam.gradingCode)) return exam.gradingCode;
  return !getTemplate(exam.templateId).sections?.examCode && codes.length === 1 ? codes[0] : '';
}

function renderGradeCodeSelect(exam) {
  const select = document.getElementById('grade-code-select');
  if (!select || !exam) return;
  const bubbled = Boolean(getTemplate(exam.templateId).sections?.examCode);
  const codes = Object.keys(exam.answerKeys || {}).sort();
  select.replaceChildren(
    new Option(bubbled ? 'Tự đọc từ phiếu' : '— Chọn mã đề —', ''),
    ...codes.map((code) => new Option(`Mã ${code}`, code))
  );
  select.value = getGradingCode(exam);
}

function renderGradeClassBar(exam) {
  renderGradeCodeSelect(exam);
  const sel = document.getElementById('grade-class-select');
  const badge = document.getElementById('grade-class-badge');
  const datalist = document.getElementById('class-options-datalist');
  if (!exam) return;

  const classes = getExamClassList(exam);
  const current = String(exam.activeClass || '').trim();

  if (sel) {
    sel.innerHTML = [
      `<option value="">— Không chọn lớp (chung) —</option>`,
      ...classes.map((c) => `<option value="${escapeHtml(c)}">Lớp ${escapeHtml(c)}</option>`)
    ].join('');
    sel.value = classes.find((c) => normClassKey(c) === normClassKey(current)) || '';
  }

  document.getElementById('btn-delete-grade-class')?.classList.toggle('hidden', !sel?.value);

  if (datalist) {
    datalist.innerHTML = classes.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');
  }

  if (badge) {
    const results = exam.results || [];
    if (current) {
      const k = normClassKey(current);
      const clsResults = results.filter((r) => normClassKey(r.className) === k);
      const clsRoster = (exam.roster || []).filter((st) => normClassKey(st.className) === k);
      badge.textContent = clsRoster.length
        ? `Lớp ${current}: đã chấm ${clsResults.length}/${clsRoster.length} bài`
        : `Lớp ${current}: đã chấm ${clsResults.length} bài`;
    } else {
      badge.textContent = classes.length
        ? `Đang chấm chung (${results.length} bài) • Chọn lớp để tách trùng SBD`
        : 'Thêm/chọn lớp trước khi chấm nhiều lớp có trùng SBD';
    }
  }
}

function updateViewerNameDatalist(exam, className = '') {
  const dl = document.getElementById('student-name-datalist');
  if (!dl || !exam) return;
  const k = normClassKey(className);
  const pool = k
    ? (exam.roster || []).filter((st) => normClassKey(st.className) === k)
    : (exam.roster || []);
  const names = [...new Set(pool.map((st) => String(st.name || '').trim()).filter(Boolean))];
  dl.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
}
let activeResultId = null;

// Debug Grid
let debugGridEnabled = false;
let draftCalibration = {};

// Template Builder
let templateBuilder = null;

// Backup Restore staging
let pendingBackupPayload = null;

// Service Worker update waiting worker
let waitingServiceWorker = null;

// Camera
let cameraStream = null;
const CAMERA_IDLE_TIMEOUT_MS = 90 * 1000;
let cameraIdleTimer = null;
let torchSupported = false;
let torchIsOn = false;
let userManuallyToggledTorch = false;
let torchAutoTurnedOn = false;
let isProbingTorchBrightness = false;
let lastTorchBrightProbeTs = 0;
let torchProbeSeq = 0;
const AUTO_TORCH_PROBE_INTERVAL_MS = 15000;
const AUTO_TORCH_OFF_THRESHOLD = 90;
let lowLightStreak = 0;
let lastLightCheckTs = 0;
const CAMERA_LENS_KEY = 'omr_camera_lens_id';
let rearCameraDevices = [];
let activeCameraDeviceId = '';

function getSavedCameraLensId() {
  try { return localStorage.getItem(CAMERA_LENS_KEY) || ''; } catch { return ''; }
}

function setSavedCameraLensId(id) {
  try { localStorage.setItem(CAMERA_LENS_KEY, id || ''); } catch {}
}

async function refreshRearCameraDevices(currentTrack) {
  const btn = document.getElementById('btn-switch-lens');
  if (!navigator.mediaDevices?.enumerateDevices) {
    btn?.classList.add('hidden');
    return;
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videos = devices.filter((d) => d.kind === 'videoinput');
    const back = videos.filter((d) => /back|rear|environment|sau|wide|ultra/i.test(d.label || ''));
    rearCameraDevices = back.length >= 2 ? back : (videos.length >= 2 ? videos : []);
    const currId = currentTrack?.getSettings?.().deviceId || '';
    if (currId) activeCameraDeviceId = currId;
    if (btn) {
      btn.classList.toggle('hidden', rearCameraDevices.length < 2);
      if (rearCameraDevices.length >= 2) {
        const idx = rearCameraDevices.findIndex((d) => d.deviceId === activeCameraDeviceId);
        btn.textContent = `Đổi ống kính (${(idx >= 0 ? idx : 0) + 1}/${rearCameraDevices.length})`;
      }
    }
  } catch {
    btn?.classList.add('hidden');
  }
}

function sampleVideoBrightness(video) {
  if (!video || !video.videoWidth || !video.videoHeight) return 128;
  const w = 64;
  const h = Math.max(1, Math.round((w * video.videoHeight) / video.videoWidth));
  cameraSampleCanvas.width = w;
  cameraSampleCanvas.height = h;
  const ctx = cameraSampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  let sum = 0;
  const total = w * h;
  for (let i = 0; i < total; i++) {
    sum += 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  }
  return sum / total;
}

async function setCameraTorch(on, { isAuto = false, isProbe = false } = {}) {
  const track = cameraStream?.getVideoTracks?.()[0];
  if (!track || !torchSupported) return false;
  if (!isAuto) {
    userManuallyToggledTorch = true;
    torchAutoTurnedOn = false;
    isProbingTorchBrightness = false;
    torchProbeSeq++;
  }
  try {
    await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] });
    torchIsOn = Boolean(on);
    const btn = document.getElementById('btn-torch');
    if (btn) {
      btn.setAttribute('aria-pressed', String(torchIsOn));
      btn.textContent = torchIsOn ? 'Tắt đèn flash' : 'Bật đèn flash';
    }
    if (!isAuto) {
      resetCameraIdleTimer();
    } else if (torchIsOn) {
      torchAutoTurnedOn = true;
      lastTorchBrightProbeTs = performance.now();
    } else if (!isProbe) {
      torchAutoTurnedOn = false;
    }
    return true;
  } catch {
    return false;
  }
}

async function probeAmbientLightForAutoTorchOff(video) {
  if (isProbingTorchBrightness || !cameraStream || !torchSupported || !torchIsOn || !torchAutoTurnedOn || userManuallyToggledTorch) {
    return;
  }
  const seq = ++torchProbeSeq;
  isProbingTorchBrightness = true;
  stableStartTime = null;
  lastTorchBrightProbeTs = performance.now();
  const cancelled = () => seq !== torchProbeSeq || !cameraStream || userManuallyToggledTorch;
  try {
    const offOk = await setCameraTorch(false, { isAuto: true, isProbe: true });
    if (!offOk || cancelled()) return;
    await new Promise((r) => setTimeout(r, 800));
    if (cancelled()) return;
    let sum = 0;
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 100));
        if (cancelled()) return;
      }
      sum += sampleVideoBrightness(video);
    }
    if (cancelled()) return;
    if (sum / 3 >= AUTO_TORCH_OFF_THRESHOLD) {
      torchAutoTurnedOn = false;
      lowLightStreak = 0;
    } else {
      await setCameraTorch(true, { isAuto: true });
    }
  } finally {
    if (seq === torchProbeSeq) {
      isProbingTorchBrightness = false;
      lastTorchBrightProbeTs = performance.now();
    }
  }
}

function clearCameraIdleTimer() {
  if (cameraIdleTimer) {
    clearTimeout(cameraIdleTimer);
    cameraIdleTimer = null;
  }
}

function resetCameraIdleTimer() {
  clearCameraIdleTimer();
  if (!cameraStream) return;
  cameraIdleTimer = setTimeout(() => {
    if (!cameraStream) return;
    stopCamera('Camera đã tự tắt sau 90 giây không quét để tiết kiệm pin. Bấm "Bật camera" để quét tiếp.');
    showToast('Đã tự tắt camera do không quét trong 90 giây để tránh nóng máy, hao pin.');
  }, CAMERA_IDLE_TIMEOUT_MS);
}
let cameraLoopRaf = null;
const cameraSampleCanvas = document.createElement('canvas');
let stableStartTime = null;
let lastStableCorners = null;
let autoCaptureCooldownUntil = 0;
let isCapturingNow = false;
let cameraPaused = false;          // đang xem bài chấm, tạm ngưng nhận diện
let waitForSheetRemoval = false;   // chống chấm lặp cùng một tờ phiếu
let sheetGoneSince = null;
let capturedFrame = null;          // ảnh thu nhỏ của tờ vừa chụp, để biết khi nào đã đổi tờ
const thumbCanvas = document.createElement('canvas');

function frameThumb(video) {
  thumbCanvas.width = 48;
  thumbCanvas.height = 64;
  const ctx = thumbCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, 48, 64);
  const px = ctx.getImageData(0, 0, 48, 64).data;
  return Uint8Array.from({ length: 48 * 64 }, (_, i) => (px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2]) / 3);
}

// Có tay đưa vào, lật tờ hoặc dời máy thì khung hình đổi nhiều
function frameChanged(video) {
  if (!capturedFrame) return false;
  const now = frameThumb(video);
  let changed = 0;
  for (let i = 0; i < now.length; i++) if (Math.abs(now[i] - capturedFrame[i]) > 40) changed++;
  return changed > now.length * 0.08;
}
const AFTER_SCAN_KEY = 'omr_after_scan';
let dupPending = null;
let wakeLock = null;

async function keepScreenOn() {
  try {
    if (!wakeLock || wakeLock.released) wakeLock = await navigator.wakeLock?.request('screen');
  } catch {}
}

// Trả về lý do nếu khung hình quá tối hoặc mờ (chỉ chặn tự chụp, nút chụp tay vẫn dùng được)
function frameProblem(video) {
  const w = 320;
  const h = Math.round((w * video.videoHeight) / video.videoWidth);
  if (!h) return null;
  cameraSampleCanvas.width = w;
  cameraSampleCanvas.height = h;
  const ctx = cameraSampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, w, h);
  const px = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  let light = 0;
  for (let i = 0; i < g.length; i++) {
    g[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    light += g[i];
  }
  if (light / g.length < 60) return 'Ánh sáng quá tối — hãy bật thêm đèn rồi giữ yên';
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w];
      sum += l; sq += l * l; n++;
    }
  }
  return sq / n - (sum / n) ** 2 < 60 ? 'Ảnh đang bị mờ — hãy giữ chắc tay để lấy nét' : null;
}

function updateScanCount() {
  const el = document.getElementById('scan-count');
  if (!el) return;
  const exam = getActiveExam();
  const results = exam?.results || [];
  const norm = (s) => String(s || '').trim().replace(/^0+/, '');
  const doneByClsSbd = new Set(results.filter((r) => norm(r.sbd)).map((r) => `${normClassKey(r.className)}::${norm(r.sbd)}`));
  const countByCls = new Map();
  results.forEach((r) => {
    const k = String(r.className || '').trim() || 'Chung';
    countByCls.set(k, (countByCls.get(k) || 0) + 1);
  });
  const classes = new Map();
  (exam?.roster || []).forEach((st) => {
    const key = String(st.className || '').trim() || 'Cả lớp';
    const c = classes.get(key) || { done: 0, total: 0 };
    c.total++;
    if (doneByClsSbd.has(`${normClassKey(st.className)}::${norm(st.sbd)}`)) c.done++;
    classes.set(key, c);
  });
  if (classes.size) {
    el.textContent = `Đã chấm: ${[...classes].map(([k, c]) => `${k} ${c.done}/${c.total}`).join(', ')}`;
  } else if (countByCls.size > 1 || (countByCls.size === 1 && !countByCls.has('Chung'))) {
    el.textContent = `Đã chấm: ${[...countByCls].map(([k, n]) => `${k}: ${n} bài`).join(', ')}`;
  } else {
    el.textContent = `Đã chấm: ${results.length} bài`;
  }
}

function resolveDuplicate(choice) {
  if (!dupPending) return;
  const { record, oldIds } = dupPending;
  dupPending = null;
  document.getElementById('dup-prompt').classList.add('hidden');
  cameraPaused = false;
  if (choice === 'new') deleteResults(oldIds);
  if (choice === 'old') {
    deleteResults([record.id]);
    document.getElementById('btn-last-result').classList.add('hidden');
    return;
  }
  finishCameraGrade(record);
}

// ============================================================================
// 1. TRẠNG THÁI KHỞI TẠO TRỐNG TRUNG TÍNH & LOCALSTORAGE
// ============================================================================

function createEmptyAnswerKey() {
  return { part1: {}, part2: {}, part3: {} };
}

/**
 * Cải tiến 2: Kỳ thi mặc định trống trung tính cho mọi bộ môn
 * (Tên: 'Kỳ thi mới', Môn học: '', Phần I: 40, Phần II: 8, Phần III: 6)
 */
function createInitialState() {
  const tpl = getTemplate('thpt_2025_3_phan');
  const scoringConfig = createDefaultScoringConfig(tpl);
  scoringConfig.part1.activeCount = 40;
  scoringConfig.part1.pointsPerQuestion = 0.25;
  scoringConfig.part2.activeCount = 8;
  scoringConfig.part3.activeCount = 6;

  const defaultExamId = 'exam_default_new';
  return {
    activeExamId: defaultExamId,
    activeCodeByExam: { [defaultExamId]: '101' },
    exams: [
      {
        id: defaultExamId,
        name: 'Kỳ thi mới',
        subject: '',
        templateId: 'thpt_2025_3_phan',
        singleExamCodeMode: false,
        createdAt: new Date().toISOString(),
        scoringConfig,
        answerKeys: {
          '101': createEmptyAnswerKey()
        },
        roster: [],
        results: []
      }
    ]
  };
}

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.exams) || parsed.exams.length === 0) return createInitialState();
    return parsed;
  } catch {
    return createInitialState();
  }
}

function saveState() {
  renderGradeCodeSelect(getActiveExam());
  // Chấm lại điểm khi đáp án / danh sách lớp / cấu hình thay đổi, trước khi lưu
  try {
    const exam = getActiveExam();
    if (exam?.results?.length) refreshAllDuplicateWarnings(exam);
  } catch (err) {
    console.warn('Không chấm lại được:', err);
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    showToast('Bộ nhớ trình duyệt gần đầy. Vui lòng bấm "Sao lưu" để tải tệp dự phòng (.json) và xóa bớt kỳ thi cũ.');
    console.error(err);
  }
}

function getActiveExam() {
  return state.exams.find((e) => e.id === state.activeExamId) || state.exams[0] || null;
}

function getActiveExamCode(exam) {
  if (!exam) return '';
  const codes = Object.keys(exam.answerKeys || {});
  if (codes.length === 0) return '';
  const saved = state.activeCodeByExam?.[exam.id];
  if (saved && exam.answerKeys[saved]) return saved;
  state.activeCodeByExam = state.activeCodeByExam || {};
  state.activeCodeByExam[exam.id] = codes[0];
  return codes[0];
}

// ============================================================================
// 2. TIỆN ÍCH CHUNG, ÂM THANH & ĐỌC ĐIỂM
// ============================================================================

let toastTimer = null;
function showToast(message) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeFileSegment(str, fallback = 'KhongTen') {
  const cleaned = String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9.-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function playBeep(isError = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isError ? 'sawtooth' : 'sine';
    osc.frequency.value = isError ? 340 : 1046;
    gain.gain.setValueAtTime(0.16, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isError ? 0.25 : 0.14));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (isError ? 0.26 : 0.15));
  } catch {}
}

/** Các nhịp đọc từng câu kèm khoảng nghỉ rõ ràng để giáo viên kịp ghi lên bài mà giọng vẫn gọn, không kéo dài buồn ngủ. */
function wrongAnswerSentences(record, withKey) {
  const out = [];
  const p1 = (record.part1?.details || []).filter((d) => d.key && !d.isCorrect)
    .map((d) => ({
      text: `Câu ${d.question}${withKey ? `, ${d.key}` : ''}.`,
      pauseAfter: withKey ? 700 : 620
    }));
  if (p1.length) {
    out.push({ text: withKey ? 'Phần một.' : 'Phần một sai.', pauseAfter: 420 });
    out.push(...p1);
  }
  const p2 = (record.part2?.details || []).map((d) => {
    const subs = Object.entries(d.subDetails).filter(([, v]) => v.key && !v.isCorrect)
      .map(([k, v]) => withKey ? `${k} ${v.key === 'Đ' ? 'đúng' : 'sai'}` : `ý ${k}`);
    return subs.length ? { text: `Câu ${d.question}, ${subs.join(', ')}.`, pauseAfter: 880 } : null;
  }).filter(Boolean);
  if (p2.length) {
    out.push({ text: withKey ? 'Phần hai.' : 'Phần hai sai.', pauseAfter: 420 });
    out.push(...p2);
  }
  const p3 = (record.part3?.details || []).filter((d) => d.key && !d.isCorrect)
    .map((d) => ({
      text: `Câu ${d.question}${withKey ? `, ${d.key.replace('-', 'âm ').replace(/[.,]/, ' phẩy ')}` : ''}.`,
      pauseAfter: withKey ? 800 : 650
    }));
  if (p3.length) {
    out.push({ text: withKey ? 'Phần ba.' : 'Phần ba sai.', pauseAfter: 420 });
    out.push(...p3);
  }
  return out.length ? out : [{ text: 'Không sai câu nào.', pauseAfter: 0 }];
}

const SPEECH_RATE_KEY = 'omr_speech_rate';
const SPEECH_VOICE_KEY = 'omr_speech_voice';
const SPEECH_RATE_MIN = 0.5;
const SPEECH_RATE_MAX = 2.0;
const SPEECH_RATE_STEP = 0.1;
let speechSeqId = 0;
let speechPauseTimer = null;

function clampSpeechRate(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1;
  const stepped = Math.round(n * 10) / 10;
  return Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, stepped));
}

function getSpeechRate() {
  try {
    const raw = localStorage.getItem(SPEECH_RATE_KEY);
    if (raw != null && raw !== '') return clampSpeechRate(raw);
  } catch {}
  return 1;
}

function renderSpeechRateUI(rate = getSpeechRate()) {
  const labelBtn = document.getElementById('btn-read-rate-reset');
  const downBtn = document.getElementById('btn-read-rate-down');
  const upBtn = document.getElementById('btn-read-rate-up');
  if (labelBtn) labelBtn.textContent = `${rate.toFixed(1)}x`;
  if (downBtn) downBtn.disabled = rate <= SPEECH_RATE_MIN + 1e-6;
  if (upBtn) upBtn.disabled = rate >= SPEECH_RATE_MAX - 1e-6;
}

function setSpeechRate(val) {
  const rate = clampSpeechRate(val);
  try { localStorage.setItem(SPEECH_RATE_KEY, rate.toFixed(1)); } catch {}
  renderSpeechRateUI(rate);
  return rate;
}

function stopVietnameseSpeech() {
  speechSeqId++;
  if (speechPauseTimer) {
    clearTimeout(speechPauseTimer);
    speechPauseTimer = null;
  }
  stopBundledSpeech();
  try { window.speechSynthesis?.cancel(); } catch {}
}

const LEGACY_PRESET_MAP = {
  '': 'bundled:nu',
  'preset:nu_chuan': 'bundled:nu',
  'preset:nu_nhe': 'bundled:nu',
  'preset:nam_tram': 'bundled:nam',
  'preset:nam_ro': 'bundled:nam',
  'preset:cham_ro': 'bundled:nu_cham'
};

function getSavedSpeechVoiceURI() {
  try {
    const raw = localStorage.getItem(SPEECH_VOICE_KEY) || '';
    if (Object.prototype.hasOwnProperty.call(LEGACY_PRESET_MAP, raw)) {
      return LEGACY_PRESET_MAP[raw];
    }
    return raw;
  } catch {
    return 'bundled:nu';
  }
}

function setSavedSpeechVoiceURI(uri) {
  try { localStorage.setItem(SPEECH_VOICE_KEY, uri || 'bundled:nu'); } catch {}
}

function isVietnameseVoice(v) {
  const lang = String(v?.lang || '').toLowerCase();
  const name = String(v?.name || '');
  return lang.startsWith('vi') || /viet|tiếng việt|hoaimy|namminh|linh/i.test(name);
}

function getSelectedSpeechProfile() {
  const savedUri = getSavedSpeechVoiceURI();
  const bundled = getBundledVoiceProfile(savedUri);
  if (bundled) {
    return { bundled, voice: null, pitch: 1.0, rateMul: bundled.rateMul };
  }
  const voices = ('speechSynthesis' in window) ? (window.speechSynthesis.getVoices?.() || []) : [];
  const viVoices = voices.filter(isVietnameseVoice);
  if (savedUri && voices.length) {
    const matched = voices.find((v) => v.voiceURI === savedUri || v.name === savedUri);
    if (matched) return { bundled: null, voice: matched, pitch: 1.0, rateMul: 1.0 };
  }
  return { bundled: BUNDLED_VOICES[0], voice: viVoices[0] || null, pitch: 1.0, rateMul: 1.0 };
}

function populateSpeechVoiceSelect() {
  bindBundledAudioUnlock();
  const sel = document.getElementById('select-read-voice');
  if (!sel) return;
  const voices = ('speechSynthesis' in window) ? (window.speechSynthesis.getVoices?.() || []) : [];
  const savedUri = getSavedSpeechVoiceURI();
  const viVoices = voices.filter(isVietnameseVoice);

  const bundledOpts = BUNDLED_VOICES.map(
    (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`
  );
  let html = `<optgroup label="Giọng chuẩn đóng gói (đồng bộ iOS / Android / PC)">${bundledOpts.join('')}</optgroup>`;

  const sysList = viVoices.length ? viVoices : voices.slice(0, 12);
  if (sysList.length) {
    const sysOpts = sysList.map((v) => {
      const cleanName = String(v.name || v.voiceURI).trim();
      const label = `${cleanName}${v.lang ? ` (${v.lang})` : ''}`;
      return `<option value="${escapeHtml(v.voiceURI)}">${escapeHtml(label)}</option>`;
    });
    html += `<optgroup label="Giọng trên thiết bị (TTS hệ thống)">${sysOpts.join('')}</optgroup>`;
  }
  sel.innerHTML = html;

  const isBundled = BUNDLED_VOICES.some((p) => p.id === savedUri);
  const isSys = sysList.some((v) => v.voiceURI === savedUri);
  sel.value = (isBundled || isSys) ? savedUri : BUNDLED_VOICES[0].id;

  const activeBundled = getBundledVoiceProfile(sel.value);
  if (activeBundled) {
    preloadBundledVoice(activeBundled.voice).catch(() => {});
  }
}

function speakWithSystemTTS(queue, { voice, pitch, rate, seq }) {
  if (!('speechSynthesis' in window)) return showToast('Thiết bị này không hỗ trợ đọc giọng nói.');
  const speakAt = (idx) => {
    if (seq !== speechSeqId || idx >= queue.length) return;
    try {
      const { text, pauseAfter = 550 } = queue[idx];
      const utter = new SpeechSynthesisUtterance(text);
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang || 'vi-VN';
      } else {
        utter.lang = 'vi-VN';
      }
      utter.rate = rate;
      utter.pitch = pitch;
      let finished = false;
      const next = () => {
        if (finished || seq !== speechSeqId) return;
        finished = true;
        if (idx + 1 >= queue.length) return;
        const scaledPause = Math.min(1400, Math.max(220, Math.round(pauseAfter / Math.sqrt(rate))));
        speechPauseTimer = setTimeout(() => {
          speechPauseTimer = null;
          speakAt(idx + 1);
        }, scaledPause);
      };
      utter.onend = next;
      utter.onerror = next;
      window.speechSynthesis.speak(utter);
    } catch {}
  };
  speakAt(0);
}

function sayVietnamese(items) {
  unlockBundledAudio();
  stopVietnameseSpeech();
  const seq = speechSeqId;
  const profile = getSelectedSpeechProfile();
  const baseRate = getSpeechRate();
  const rate = Math.max(0.5, Math.min(2.0, Math.round(baseRate * profile.rateMul * 100) / 100));
  const queue = (items || [])
    .map((item) => typeof item === 'string' ? { text: item, pauseAfter: 550 } : item)
    .filter((item) => item && String(item.text || '').trim());
  if (!queue.length) return;

  if (profile.bundled) {
    speakBundledItems(queue, { profileId: profile.bundled.id, baseRate })
      .then((handled) => {
        if (!handled && seq === speechSeqId) {
          speakWithSystemTTS(queue, { voice: profile.voice, pitch: profile.pitch, rate, seq });
        }
      })
      .catch(() => {
        if (seq === speechSeqId) {
          speakWithSystemTTS(queue, { voice: profile.voice, pitch: profile.pitch, rate, seq });
        }
      });
    return;
  }

  speakWithSystemTTS(queue, { voice: profile.voice, pitch: profile.pitch, rate, seq });
}

function sbdSentence(record) {
  const cleanSbd = String(record?.sbd || '').replace(/\s+/g, '');
  if (!cleanSbd || cleanSbd === '---') return null;
  return { text: `Số báo danh ${cleanSbd.split('').join(' ')}.`, pauseAfter: 650 };
}

function readWrongAnswers(record) {
  if (record.status === 'MISSING_EXAM_CODE') return sayVietnamese([{ text: 'Chưa có mã đề, không đọc được câu sai.', pauseAfter: 0 }]);
  const withKey = document.getElementById('toggle-read-key')?.checked;
  const items = [];
  const sbdItem = sbdSentence(record);
  if (sbdItem) items.push(sbdItem);
  const wrongItems = wrongAnswerSentences(record, withKey);
  if (wrongItems.length) {
    wrongItems[wrongItems.length - 1] = { ...wrongItems[wrongItems.length - 1], pauseAfter: Math.max(700, wrongItems[wrongItems.length - 1].pauseAfter || 0) };
    items.push(...wrongItems);
  }
  const partScores = sectionScoreSentences(record);
  if (partScores.length) {
    partScores[partScores.length - 1] = { ...partScores[partScores.length - 1], pauseAfter: 700 };
    items.push(...partScores);
  }
  items.push({ text: `Tổng điểm, ${formatScoreSpeech(record.totalScore)} điểm.`, pauseAfter: 0 });
  sayVietnamese(items);
}

function formatScoreSpeech(val) {
  return String(val ?? 0).replace('.', ' phẩy ');
}

function sectionScoreSentences(record) {
  const out = [];
  if (record.part1?.activeCount > 0) {
    out.push({ text: `Điểm phần một, ${formatScoreSpeech(record.part1.score)}.`, pauseAfter: 600 });
  }
  if (record.part2?.activeCount > 0) {
    out.push({ text: `Điểm phần hai, ${formatScoreSpeech(record.part2.score)}.`, pauseAfter: 600 });
  }
  if (record.part3?.activeCount > 0) {
    out.push({ text: `Điểm phần ba, ${formatScoreSpeech(record.part3.score)}.`, pauseAfter: 600 });
  }
  if (record.essayScore != null && Number.isFinite(Number(record.essayScore))) {
    out.push({ text: `Điểm tự luận, ${formatScoreSpeech(record.essayScore)}.`, pauseAfter: 600 });
  }
  return out;
}

function speakScoreVietnamese(record) {
  const voiceEnabled = document.getElementById('toggle-voice-score')?.checked ?? true;
  const readWrong = document.getElementById('toggle-read-wrong')?.checked;
  if (!voiceEnabled && !readWrong) return;
  if (voiceEnabled) playBeep(record.needsReview);
  const items = [];
  if (record.status === 'MISSING_EXAM_CODE') {
    if (voiceEnabled) {
      items.push({ text: `Cảnh báo, sai mã đề ${record.examCode || 'trống'}.`, pauseAfter: 0 });
    }
    if (items.length) sayVietnamese(items);
    return;
  }
  const sbdItem = sbdSentence(record);
  if (sbdItem) items.push(sbdItem);
  if (readWrong) {
    const wrongItems = wrongAnswerSentences(record, document.getElementById('toggle-read-key')?.checked);
    if (wrongItems.length) {
      wrongItems[wrongItems.length - 1] = {
        ...wrongItems[wrongItems.length - 1],
        pauseAfter: Math.max(700, wrongItems[wrongItems.length - 1].pauseAfter || 0)
      };
      items.push(...wrongItems);
    }
  }
  const partScores = sectionScoreSentences(record);
  if (partScores.length) {
    partScores[partScores.length - 1] = { ...partScores[partScores.length - 1], pauseAfter: 700 };
    items.push(...partScores);
  }
  items.push({ text: `Tổng điểm, ${formatScoreSpeech(record.totalScore)} điểm.`, pauseAfter: 0 });
  if (items.length) sayVietnamese(items);
}

function updateNetworkBadge() {
  const online = navigator.onLine;
  const desktop = document.getElementById('network-status-desktop');
  const mobile = document.getElementById('network-status-mobile');
  if (desktop) {
    desktop.innerHTML = online
      ? '<span class="w-2 h-2 rounded-full bg-emerald-500"></span> Trực tuyến'
      : '<span class="w-2 h-2 rounded-full bg-amber-500"></span> Ngoại tuyến';
  }
  if (mobile) {
    mobile.innerHTML = online
      ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Sẵn sàng'
      : '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Ngoại tuyến';
  }
}

// ============================================================================
// 3. ĐIỀU HƯỚNG & OPENCV
// ============================================================================

function ensureOpenCVLoaded(forceRetry = false) {
  const bar = document.getElementById('opencv-progress-bar');
  const txt = document.getElementById('opencv-status-text');
  const pct = document.getElementById('opencv-status-pct');
  const retryBtn = document.getElementById('btn-retry-opencv');

  const loader = forceRetry ? retryLoadOpenCV : loadOpenCV;
  return loader(({ percent, text, status }) => {
    if (bar) {
      bar.style.width = `${percent}%`;
      bar.classList.toggle('bg-rose-600', status === 'error');
      bar.classList.toggle('bg-emerald-600', status === 'ready');
      bar.classList.toggle('bg-brand-600', status === 'loading');
    }
    if (txt) {
      txt.textContent = text;
      txt.classList.toggle('text-rose-700', status === 'error');
      txt.classList.toggle('text-emerald-700', status === 'ready');
      txt.classList.toggle('text-slate-700', status === 'loading');
    }
    if (pct) pct.textContent = `${percent}%`;
    if (retryBtn) {
      retryBtn.classList.toggle('hidden', status !== 'error');
    }
  });
}

function switchMainTab(tabId) {
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabId}`);
  });
  document.getElementById('btn-retry-opencv')?.addEventListener('click', () => {
    ensureOpenCVLoaded(true).catch(() => {});
  });

  document.querySelectorAll('.nav-tab-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === tabId);
  });

  const titleEl = document.getElementById('header-title');
  if (titleEl) titleEl.textContent = TAB_TITLES[tabId] || 'Chấm Thi OMR';

  if (tabId !== 'scan') stopCamera();
  if (tabId === 'scan') {
    ensureOpenCVLoaded().catch(() => {});
    renderReviewQueue();
  } else if (tabId === 'templates') {
    initTemplateBuilderOnce();
    renderTemplatePreview();
  } else if (tabId === 'scores') {
    renderScoresDashboard();
  }
}

function switchSubTab(subtabId) {
  document.querySelectorAll('.subtab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `subtab-${subtabId}`);
  });
  document.querySelectorAll('.subtab-btn').forEach((btn) => {
    const active = btn.dataset.subtab === subtabId;
    btn.classList.toggle('bg-white', active);
    btn.classList.toggle('text-brand-700', active);
    btn.classList.toggle('shadow-sm', active);
    btn.classList.toggle('font-semibold', active);
    btn.classList.toggle('text-slate-600', !active);
    btn.classList.toggle('font-medium', !active);
  });
}

function switchScanMode(mode) {
  document.getElementById('scan-mode-upload').classList.toggle('hidden', mode !== 'upload');
  document.getElementById('scan-mode-camera').classList.toggle('hidden', mode !== 'camera');
  document.querySelectorAll('.scan-mode-btn').forEach((btn) => {
    const active = btn.dataset.scanMode === mode;
    btn.classList.toggle('bg-white', active);
    btn.classList.toggle('text-brand-700', active);
    btn.classList.toggle('shadow-sm', active);
    btn.classList.toggle('font-semibold', active);
    btn.classList.toggle('text-slate-600', !active);
    btn.classList.toggle('font-medium', !active);
  });
  if (mode !== 'camera') stopCamera();
}

function switchTemplateTabMode(mode) {
  document.getElementById('tpl-mode-builder').classList.toggle('hidden', mode !== 'builder');
  document.getElementById('tpl-mode-preview').classList.toggle('hidden', mode !== 'preview');
  document.querySelectorAll('.tpl-mode-btn').forEach((btn) => {
    const active = btn.dataset.tplMode === mode;
    btn.classList.toggle('bg-white', active);
    btn.classList.toggle('text-brand-700', active);
    btn.classList.toggle('shadow-sm', active);
    btn.classList.toggle('font-semibold', active);
    btn.classList.toggle('text-slate-600', !active);
    btn.classList.toggle('font-medium', !active);
  });
  if (mode === 'preview') renderTemplatePreview();
}

// ============================================================================
// 4. TAB 1: KỲ THI, ĐÁP ÁN, QUÉT PHIẾU ĐÁP ÁN GỐC & DANH SÁCH LỚP
// ============================================================================

function populateTemplateSelects() {
  const templates = getTemplateList();
  const optionsHtml = templates
    .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}${t.isCustom ? ' ★' : ''}</option>`)
    .join('');

  ['new-exam-template', 'cfg-exam-template', 'preview-template-select'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = optionsHtml;
    if (prev && templates.some((t) => t.id === prev)) el.value = prev;
  });
  const loadSel = document.getElementById('builder-load-existing');
  if (loadSel) {
    loadSel.innerHTML = `<option value="">Nạp mẫu có sẵn...</option>${optionsHtml}`;
  }
}

function renderAll() {
  populateTemplateSelects();
  const exam = getActiveExam();
  renderExamSelector(exam);
  renderExamConfig(exam);
  renderAnswerKeysSection(exam);
  renderRosterTable(exam);
  renderGradeClassBar(exam);
  renderReviewQueue();
  renderScoresDashboard();
}

function renderExamSelector(exam) {
  const select = document.getElementById('exam-selector');
  const headerSub = document.getElementById('header-active-exam');
  if (select) {
    select.innerHTML = state.exams
      .map((e) => {
        const tpl = getTemplate(e.templateId);
        return `<option value="${escapeHtml(e.id)}" ${e.id === exam?.id ? 'selected' : ''}>${escapeHtml(e.name)} — ${escapeHtml(tpl.shortName)}</option>`;
      })
      .join('');
  }
  if (headerSub) {
    headerSub.textContent = exam ? `${exam.name} (${getTemplate(exam.templateId).shortName})` : 'Kỳ thi mới';
  }
}

function renderExamConfig(exam) {
  if (!exam) return;
  const tpl = getTemplate(exam.templateId);
  const cfg = exam.scoringConfig;

  document.getElementById('cfg-exam-name').value = exam.name || '';
  document.getElementById('cfg-exam-subject').value = exam.subject || '';
  document.getElementById('cfg-exam-template').value = exam.templateId;
  document.getElementById('cfg-template-desc').textContent = tpl.description;
  document.getElementById('cfg-single-code-mode').checked = Boolean(exam.singleExamCodeMode);

  const p1Max = tpl.sections.part1?.totalQuestions || 0;
  const p2Max = tpl.sections.part2?.totalQuestions || 0;
  const p3Max = tpl.sections.part3?.totalQuestions || 0;

  document.getElementById('cfg-p1-max-hint').textContent = `Tối đa ${p1Max} câu`;
  const p1CountEl = document.getElementById('cfg-p1-count');
  p1CountEl.max = p1Max;
  p1CountEl.value = cfg.part1.activeCount;
  document.getElementById('cfg-p1-points').value = cfg.part1.pointsPerQuestion;

  const p2Box = document.getElementById('cfg-part2-box');
  p2Box.classList.toggle('opacity-50', p2Max === 0);
  document.getElementById('cfg-p2-max-hint').textContent = p2Max > 0 ? `Tối đa ${p2Max} câu` : 'Không có trên mẫu này';
  const p2CountEl = document.getElementById('cfg-p2-count');
  p2CountEl.max = p2Max;
  p2CountEl.disabled = p2Max === 0;
  p2CountEl.value = p2Max > 0 ? cfg.part2.activeCount : 0;

  const prog = cfg.part2.progressivePoints || { 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 };
  [1, 2, 3, 4].forEach((n) => {
    const inp = document.getElementById(`cfg-p2-s${n}`);
    inp.disabled = p2Max === 0;
    inp.value = prog[n];
  });

  const p3Box = document.getElementById('cfg-part3-box');
  p3Box.classList.toggle('opacity-50', p3Max === 0);
  document.getElementById('cfg-p3-max-hint').textContent = p3Max > 0 ? `Tối đa ${p3Max} câu` : 'Không có trên mẫu này';
  const p3CountEl = document.getElementById('cfg-p3-count');
  p3CountEl.max = p3Max;
  p3CountEl.disabled = p3Max === 0;
  p3CountEl.value = p3Max > 0 ? cfg.part3.activeCount : 0;

  const p3PtsEl = document.getElementById('cfg-p3-points');
  p3PtsEl.disabled = p3Max === 0;
  p3PtsEl.value = cfg.part3.pointsPerQuestion;

  updateLiveMaxScorePreview(tpl);
}

function readConfigInputs(tpl) {
  const p1Max = tpl.sections.part1?.totalQuestions || 0;
  const p2Max = tpl.sections.part2?.totalQuestions || 0;
  const p3Max = tpl.sections.part3?.totalQuestions || 0;
  return {
    part1: {
      activeCount: Math.min(p1Max, Math.max(0, parseInt(document.getElementById('cfg-p1-count').value || '0', 10))),
      pointsPerQuestion: Math.max(0, parseFloat(document.getElementById('cfg-p1-points').value || '0'))
    },
    part2: {
      activeCount: Math.min(p2Max, Math.max(0, parseInt(document.getElementById('cfg-p2-count').value || '0', 10))),
      progressivePoints: {
        0: 0,
        1: Math.max(0, parseFloat(document.getElementById('cfg-p2-s1').value || '0')),
        2: Math.max(0, parseFloat(document.getElementById('cfg-p2-s2').value || '0')),
        3: Math.max(0, parseFloat(document.getElementById('cfg-p2-s3').value || '0')),
        4: Math.max(0, parseFloat(document.getElementById('cfg-p2-s4').value || '0'))
      }
    },
    part3: {
      activeCount: Math.min(p3Max, Math.max(0, parseInt(document.getElementById('cfg-p3-count').value || '0', 10))),
      pointsPerQuestion: Math.max(0, parseFloat(document.getElementById('cfg-p3-points').value || '0')),
      tolerance: 1e-6
    }
  };
}

function updateLiveMaxScorePreview(tpl) {
  document.getElementById('cfg-max-score').textContent = calculateMaxScore(readConfigInputs(tpl), tpl).total;
}

function renderAnswerKeysSection(exam) {
  if (!exam) return;
  const codes = Object.keys(exam.answerKeys || {});
  document.getElementById('badge-code-count').textContent = codes.length;
  const activeCode = getActiveExamCode(exam);
  document.getElementById('active-code-label').textContent = activeCode || 'Chưa có mã đề';

  const pillsEl = document.getElementById('exam-code-pills');
  pillsEl.innerHTML = codes.length === 0
    ? '<span class="text-xs text-slate-400">Hãy thêm ít nhất 1 mã đề (VD: 101)</span>'
    : codes
        .map((code) => `<button type="button" data-code="${escapeHtml(code)}" class="code-pill-btn min-h-[2.25rem] px-3.5 py-1.5 rounded-xl text-xs font-mono font-bold transition ${code === activeCode ? 'bg-brand-700 text-white shadow-sm' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}">Mã ${escapeHtml(code)}</button>`)
        .join('');

  const container = document.getElementById('answer-editor-container');
  if (!activeCode) {
    container.innerHTML = '<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-sm text-slate-500">Chưa có mã đề nào.</div>';
    return;
  }

  const keyObj = exam.answerKeys[activeCode];
  const cfg = exam.scoringConfig;
  let html = '';

  if (cfg.part1.activeCount > 0) {
    const items = [];
    for (let q = 1; q <= cfg.part1.activeCount; q++) {
      const val = keyObj.part1?.[q] || '';
      const btns = ['A', 'B', 'C', 'D']
        .map((opt) => `<button type="button" data-p1-q="${q}" data-opt="${opt}" class="bubble-btn ${val === opt ? 'selected' : ''}">${opt}</button>`)
        .join('');
      items.push(`<div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border border-slate-100 bg-slate-50/50"><span class="text-xs font-bold text-slate-600 w-10">C.${q}</span><div class="flex items-center gap-1.5">${btns}</div></div>`);
    }
    html += `<div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3"><div class="flex flex-wrap items-center justify-between gap-2"><h4 class="font-bold text-slate-900 text-sm">Phần I — Trắc nghiệm ABCD (${cfg.part1.activeCount} câu)</h4><span class="text-xs text-slate-500">${cfg.part1.pointsPerQuestion} đ/câu</span></div><div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">${items.join('')}</div></div>`;
  }

  if (cfg.part2.activeCount > 0) {
    const cards = [];
    for (let q = 1; q <= cfg.part2.activeCount; q++) {
      const qObj = keyObj.part2?.[q] || {};
      const rows = ['a', 'b', 'c', 'd']
        .map((sub) => {
          const val = qObj[sub] || '';
          return `<div class="flex items-center justify-between py-1"><span class="text-xs font-semibold text-slate-600">${sub})</span><div class="flex items-center gap-1.5"><button type="button" data-p2-q="${q}" data-sub="${sub}" data-val="Đ" class="bubble-btn ${val === 'Đ' ? 'selected' : ''}">Đ</button><button type="button" data-p2-q="${q}" data-sub="${sub}" data-val="S" class="bubble-btn ${val === 'S' ? 'selected-false' : ''}">S</button></div></div>`;
        })
        .join('');
      cards.push(`<div class="rounded-xl border border-slate-200 p-3 bg-slate-50/40"><div class="text-xs font-bold text-slate-800 mb-2 pb-1 border-b border-slate-200">Câu ${q}</div><div class="divide-y divide-slate-100">${rows}</div></div>`);
    }
    html += `<div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3"><div class="flex flex-wrap items-center justify-between gap-2"><h4 class="font-bold text-slate-900 text-sm">Phần II — Đúng / Sai (${cfg.part2.activeCount} câu)</h4><span class="text-xs text-slate-500">Thang lũy tiến: ${cfg.part2.progressivePoints[1]} / ${cfg.part2.progressivePoints[2]} / ${cfg.part2.progressivePoints[3]} / ${cfg.part2.progressivePoints[4]} đ</span></div><div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">${cards.join('')}</div></div>`;
  }

  if (cfg.part3.activeCount > 0) {
    const inputs = [];
    for (let q = 1; q <= cfg.part3.activeCount; q++) {
      const rawVal = keyObj.part3?.[q] ?? '';
      const parsed = normalizeNumericAnswer(rawVal);
      const hint = rawVal
        ? parsed.valid ? `<span class="text-emerald-600">= ${escapeHtml(parsed.numericValue)}</span>` : '<span class="text-rose-600">Sai định dạng</span>'
        : '<span class="text-slate-400">VD: -2,5</span>';
      inputs.push(`<div class="rounded-xl border border-slate-200 p-3 bg-slate-50/50 space-y-1.5"><div class="flex items-center justify-between"><label class="text-xs font-bold text-slate-700">Câu ${q}</label><span class="text-[11px] font-mono" id="p3-hint-${q}">${hint}</span></div><input type="text" data-p3-q="${q}" value="${escapeHtml(rawVal)}" maxlength="12" placeholder="Nhập số (- và ,)" class="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white font-mono text-sm font-semibold"></div>`);
    }
    html += `<div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3"><div class="flex flex-wrap items-center justify-between gap-2"><h4 class="font-bold text-slate-900 text-sm">Phần III — Trả lời ngắn (${cfg.part3.activeCount} câu)</h4><span class="text-xs text-slate-500">${cfg.part3.pointsPerQuestion} đ/câu</span></div><div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">${inputs.join('')}</div></div>`;
  }

  container.innerHTML = html || '<div class="text-sm text-slate-500 p-4">Số câu chấm hiện đang bằng 0.</div>';
}

/**
 * Cải tiến 4: Quét tờ phiếu đã tô sẵn đáp án chuẩn để tự điền vào bảng đáp án của mã đề đang chọn
 */
let pendingScannedKeyDraft = null;
let tesseractLoadPromise = null;

function openAnswerKeyPreviewModal(draft, cfg) {
  pendingScannedKeyDraft = draft;
  const modal = document.getElementById('answer-key-preview-modal');
  const codeInput = document.getElementById('key-preview-code-input');
  const statsEl = document.getElementById('key-preview-stats');
  const warnEl = document.getElementById('key-preview-warnings');
  const contentEl = document.getElementById('key-preview-content');

  codeInput.value = draft.detectedCode || draft.fallbackCode || '101';
  statsEl.innerHTML = `
    <div>Phần I (ABCD): <strong class="text-brand-700">${draft.counts.p1}/${cfg.part1.activeCount} câu</strong></div>
    <div>Phần II (Đúng/Sai): <strong class="text-brand-700">${draft.counts.p2}/${cfg.part2.activeCount} câu</strong></div>
    <div>Phần III (Trả lời ngắn): <strong class="text-brand-700">${draft.counts.p3}/${cfg.part3.activeCount} câu</strong></div>
  `;

  if (draft.issues && draft.issues.length > 0) {
    warnEl.classList.remove('hidden');
    warnEl.textContent = `Lưu ý khi quét: ${draft.issues.slice(0, 3).join(' • ')}`;
  } else {
    warnEl.classList.add('hidden');
    warnEl.textContent = '';
  }

  const blocks = [];
  if (cfg.part1.activeCount > 0) {
    const items = [];
    for (let q = 1; q <= cfg.part1.activeCount; q++) {
      const val = escapeHtml(draft.key.part1[q] || '—');
      items.push(`<span class="inline-block px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono">${q}.${val}</span>`);
    }
    blocks.push(`<div><div class="font-bold text-slate-800 mb-1">Phần I</div><div class="flex flex-wrap gap-1">${items.join('')}</div></div>`);
  }
  if (cfg.part2.activeCount > 0) {
    const items = [];
    for (let q = 1; q <= cfg.part2.activeCount; q++) {
      const o = draft.key.part2[q] || {};
      const str = escapeHtml(['a', 'b', 'c', 'd'].map((s) => `${s}:${o[s] || '-'}`).join(' '));
      items.push(`<div class="px-2 py-1 rounded bg-white border border-slate-200 font-mono">Câu ${q}: ${str}</div>`);
    }
    blocks.push(`<div><div class="font-bold text-slate-800 mb-1">Phần II</div><div class="grid grid-cols-1 sm:grid-cols-2 gap-1">${items.join('')}</div></div>`);
  }
  if (cfg.part3.activeCount > 0) {
    const items = [];
    for (let q = 1; q <= cfg.part3.activeCount; q++) {
      const val = escapeHtml(draft.key.part3[q] || '—');
      items.push(`<span class="inline-block px-2 py-0.5 rounded bg-white border border-slate-200 font-mono">C${q}: ${val}</span>`);
    }
    blocks.push(`<div><div class="font-bold text-slate-800 mb-1">Phần III</div><div class="flex flex-wrap gap-1">${items.join('')}</div></div>`);
  }

  contentEl.innerHTML = blocks.join('');
  modal.classList.remove('hidden');
}

function closeAnswerKeyPreviewModal() {
  pendingScannedKeyDraft = null;
  document.getElementById('answer-key-preview-modal')?.classList.add('hidden');
}

function applyPendingScannedKey() {
  if (!pendingScannedKeyDraft) return;
  const exam = getActiveExam();
  if (!exam) return;

  const targetCode = String(document.getElementById('key-preview-code-input')?.value || '').trim() || pendingScannedKeyDraft.fallbackCode || '101';
  exam.answerKeys[targetCode] = pendingScannedKeyDraft.key;
  exam.activeExamCode = targetCode;
  state.activeCodeByExam[exam.id] = targetCode;
  saveState();
  renderAnswerKeysSection(exam);

  const statusEl = document.getElementById('scan-key-status');
  if (statusEl) {
    const c = pendingScannedKeyDraft.counts;
    statusEl.classList.remove('hidden');
    statusEl.textContent = `Đã áp dụng phiếu đáp án mẫu vào mã đề ${targetCode}: P.I ${c.p1} câu, P.II ${c.p2} câu, P.III ${c.p3} câu.`;
  }

  closeAnswerKeyPreviewModal();
  playBeep(false);
  showToast(`Đã điền tự động đáp án cho mã đề ${targetCode}!`);
}

async function handleScanMasterAnswerKey(file) {
  const exam = getActiveExam();
  if (!exam) return;
  const fallbackCode = getActiveExamCode(exam) || '101';

  const statusEl = document.getElementById('scan-key-status');
  statusEl.classList.remove('hidden');
  statusEl.textContent = 'Đang nhận diện phiếu đáp án mẫu...';

  try {
    await ensureOpenCVLoaded();
    const imgEl = await loadImageElementFromFile(file);
    const tpl = getTemplate(exam.templateId);
    const omr = await processSheetImage(imgEl, tpl);

    const cfg = exam.scoringConfig;
    const newKey = createEmptyAnswerKey();
    let p1Count = 0;
    let p2Count = 0;
    let p3Count = 0;

    for (let q = 1; q <= cfg.part1.activeCount; q++) {
      if (omr.answers.part1?.[q]) {
        newKey.part1[q] = omr.answers.part1[q];
        p1Count++;
      }
    }
    for (let q = 1; q <= cfg.part2.activeCount; q++) {
      const qObj = omr.answers.part2?.[q] || {};
      newKey.part2[q] = { a: qObj.a || '', b: qObj.b || '', c: qObj.c || '', d: qObj.d || '' };
      if (qObj.a || qObj.b || qObj.c || qObj.d) p2Count++;
    }
    for (let q = 1; q <= cfg.part3.activeCount; q++) {
      if (omr.answers.part3?.[q]) {
        newKey.part3[q] = omr.answers.part3[q];
        p3Count++;
      }
    }

    const detectedCode = String(omr.examCode || '').replace(/[^0-9A-Za-z]/g, '').trim();
    statusEl.textContent = `Đã quét xong phiếu đáp án mẫu (Mã đề: ${detectedCode || fallbackCode}) — vui lòng xác nhận trong hộp thoại.`;

    openAnswerKeyPreviewModal({
      detectedCode,
      fallbackCode,
      key: newKey,
      counts: { p1: p1Count, p2: p2Count, p3: p3Count },
      issues: omr.issues || []
    }, cfg);
  } catch (err) {
    console.error(err);
    statusEl.textContent = `Không thể đọc phiếu đáp án mẫu: ${err.message || 'Ảnh chưa rõ nét'}. Vui lòng chụp lại đủ sáng và thấy đủ 4 ô vuông đen ở 4 góc.`;
    showToast('Không đọc được phiếu đáp án mẫu. Vui lòng chụp ảnh rõ nét, đủ 4 góc định vị và thử lại.');
  }
}

/**
 * Bộ phân tích chuỗi đáp án thông minh:
 * - Bảng nhiều mã đề xuất từ McMIX / SmartTest / Excel (hàng tiêu đề chứa các mã đề 3-4 chữ số)
 * - Phân đoạn theo "Mã đề 101 ... Mã đề 102 ..."
 * - Chuỗi đánh số "1.A 2.B 3.C...", "Câu 1: A", "1A 2B 3C"
 * - Phần II (Đúng/Sai: "1. Đ S Đ S" hoặc "1a-Đ 1b-S...") & Phần III (Trả lời ngắn)
 * - Chuỗi chữ cái liền nhau "ABCDABCD..."
 */
export function parseSmartAnswerText(rawText, fallbackCode = '101', cfg = null) {
  const text = String(rawText || '').replace(/\r/g, '').trim();
  if (!text) return {};

  const maxP1 = cfg?.part1?.activeCount ?? 60;
  const maxP2 = cfg?.part2?.activeCount ?? 8;
  const maxP3 = cfg?.part3?.activeCount ?? 6;

  const ensureKey = (map, code) => {
    const c = String(code || fallbackCode || '101').trim();
    if (!map[c]) map[c] = createEmptyAnswerKey();
    return map[c];
  };

  const result = {};
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  // Dạng 1: Bảng nhiều mã đề theo cột (McMIX / SmartTest / Excel)
  if (lines.length >= 2) {
    const headerCells = lines[0].split(/\t+|\s{2,}|\|/).map((s) => s.trim()).filter(Boolean);
    const codeCols = [];
    headerCells.forEach((cell, idx) => {
      const m = cell.match(/^(?:mã\s*đề\s*|đề\s*)?(\d{2,4})$/i);
      if (m && idx > 0) codeCols.push({ colIdx: idx, code: m[1] });
    });

    if (codeCols.length >= 2) {
      let currentPart = 1;
      for (let r = 1; r < lines.length; r++) {
        const line = lines[r];
        if (/phần\s*ii\b|đúng\s*\/?\s*sai/i.test(line)) { currentPart = 2; continue; }
        if (/phần\s*iii\b|trả\s*lời\s*ngắn/i.test(line)) { currentPart = 3; continue; }
        if (/phần\s*i\b/i.test(line)) { currentPart = 1; continue; }

        const cells = line.split(/\t+|\s{2,}|\|/).map((s) => s.trim()).filter(Boolean);
        if (cells.length < 2) continue;
        const qMatch = cells[0].match(/(\d+)/);
        if (!qMatch) continue;
        const qNum = parseInt(qMatch[1], 10);

        for (const { colIdx, code } of codeCols) {
          const rawVal = cells[colIdx];
          if (!rawVal) continue;
          const kObj = ensureKey(result, code);
          const up = rawVal.toUpperCase().replace(/[^A-DĐS0-9.,-]/g, '');
          if (currentPart === 1 && /^[ABCD]$/.test(up) && qNum <= maxP1) {
            kObj.part1[qNum] = up;
          } else if (currentPart === 2 || /^[ĐDS]{4}$/.test(up)) {
            const norm = up.replace(/D/g, 'Đ');
            if (norm.length === 4 && qNum <= maxP2) {
              kObj.part2[qNum] = { a: norm[0], b: norm[1], c: norm[2], d: norm[3] };
            }
          } else if (currentPart === 3 && qNum <= maxP3) {
            kObj.part3[qNum] = rawVal.replace(/\s+/g, '');
          }
        }
      }
      if (Object.keys(result).length > 0) return result;
    }
  }

  // Dạng 2: Tách theo từng khối "Mã đề 101 ... Mã đề 102 ..."
  const codeBlockRegex = /(?:^|\n)\s*(?:mã\s*đề|đề\s*số|code)\s*[:#-]?\s*([A-Za-z0-9_-]{2,8})\b/gi;
  const matches = [...text.matchAll(codeBlockRegex)];
  const sections = [];
  if (matches.length > 0) {
    for (let i = 0; i < matches.length; i++) {
      const code = matches[i][1];
      const start = matches[i].index + matches[i][0].length;
      const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
      sections.push({ code, body: text.slice(start, end) });
    }
  } else {
    sections.push({ code: fallbackCode || '101', body: text });
  }

  for (const sec of sections) {
    const kObj = ensureKey(result, sec.code);
    const body = sec.body;

    const p2Split = body.split(/phần\s*ii\b[^\n]*/i);
    const p1Text = p2Split[0] || '';
    const afterP1 = p2Split.length > 1 ? p2Split.slice(1).join('\n') : '';
    const p3Split = afterP1.split(/phần\s*iii\b[^\n]*/i);
    const p2Text = p3Split[0] || '';
    const p3Text = p3Split.length > 1 ? p3Split.slice(1).join('\n') : '';

    // Parse Phần I: "1.A", "1: A", "Câu 1: B", "1A"
    const p1PairRegex = /(?:câu\s*)?(\d{1,2})\s*[.):\-–]?\s*([ABCD])\b/gi;
    let p1Found = 0;
    for (const m of p1Text.matchAll(p1PairRegex)) {
      const q = parseInt(m[1], 10);
      if (q >= 1 && q <= maxP1) {
        kObj.part1[q] = m[2].toUpperCase();
        p1Found++;
      }
    }

    if (p1Found === 0) {
      const letters = p1Text.toUpperCase().match(/\b[ABCD]\b/g) || p1Text.toUpperCase().replace(/[^ABCD]/g, '').split('');
      letters.slice(0, maxP1).forEach((ch, idx) => {
        if (/^[ABCD]$/.test(ch)) kObj.part1[idx + 1] = ch;
      });
    }

    if (p2Text.trim()) {
      const tfLineRegex = /(?:câu\s*)?(\d{1,2})\s*[.):\-–]?\s*([ĐDSđds])[\s,;/|-]*([ĐDSđds])[\s,;/|-]*([ĐDSđds])[\s,;/|-]*([ĐDSđds])/g;
      for (const m of p2Text.matchAll(tfLineRegex)) {
        const q = parseInt(m[1], 10);
        if (q >= 1 && q <= maxP2) {
          kObj.part2[q] = {
            a: normalizeTrueFalseValue(m[2]),
            b: normalizeTrueFalseValue(m[3]),
            c: normalizeTrueFalseValue(m[4]),
            d: normalizeTrueFalseValue(m[5])
          };
        }
      }
    }

    if (p3Text.trim()) {
      const saRegex = /(?:câu\s*)?(\d{1,2})\s*[.):\-–]\s*(-?\d+(?:[.,]\d+)?)/gi;
      for (const m of p3Text.matchAll(saRegex)) {
        const q = parseInt(m[1], 10);
        if (q >= 1 && q <= maxP3) {
          kObj.part3[q] = m[2].replace('.', ',');
        }
      }
    }
  }

  for (const [code, kObj] of Object.entries(result)) {
    const hasAny =
      Object.keys(kObj.part1).length > 0 ||
      Object.keys(kObj.part2).length > 0 ||
      Object.keys(kObj.part3).length > 0;
    if (!hasAny) delete result[code];
  }

  return result;
}

function loadTesseractCDN() {
  if (window.Tesseract && typeof window.Tesseract.recognize === 'function') {
    return Promise.resolve(window.Tesseract);
  }
  if (tesseractLoadPromise) return tesseractLoadPromise;

  tesseractLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else {
        tesseractLoadPromise = null;
        reject(new Error('Không khởi tạo được Tesseract.js.'));
      }
    };
    script.onerror = () => {
      script.remove();
      tesseractLoadPromise = null;
      reject(new Error('Cần kết nối mạng để tải bộ nhận dạng chữ Tesseract.js lần đầu.'));
    };
    document.head.appendChild(script);
  });

  return tesseractLoadPromise;
}

function updateOcrParsePreview() {
  const exam = getActiveExam();
  const textarea = document.getElementById('ocr-paste-textarea');
  const previewEl = document.getElementById('ocr-parse-preview');
  if (!exam || !textarea || !previewEl) return;

  const fallbackCode = getActiveExamCode(exam) || '101';
  const parsed = parseSmartAnswerText(textarea.value, fallbackCode, exam.scoringConfig);
  const codes = Object.keys(parsed);

  if (codes.length === 0) {
    previewEl.innerHTML = '<span class="text-slate-500">Chưa nhận diện được đáp án hợp lệ. Hãy dán chuỗi dạng <code>1.A 2.B 3.C...</code> hoặc bảng nhiều mã đề từ Word/Excel/McMIX.</span>';
    return;
  }

  const rows = codes.map((code) => {
    const k = parsed[code];
    const p1 = Object.keys(k.part1).length;
    const p2 = Object.keys(k.part2).length;
    const p3 = Object.keys(k.part3).length;
    return `<div class="flex items-center justify-between py-1 border-b border-slate-200/70 last:border-0">
      <span class="font-mono font-bold text-brand-800">Mã đề ${escapeHtml(code)}</span>
      <span class="text-slate-700">P.I: <strong>${p1}</strong> • P.II: <strong>${p2}</strong> • P.III: <strong>${p3}</strong></span>
    </div>`;
  });

  previewEl.innerHTML = `
    <div class="font-bold text-emerald-700 mb-1">Nhận diện sẵn sàng ${codes.length} mã đề:</div>
    ${rows.join('')}
  `;
}

async function handleOcrAnswerKeyImage(file) {
  const wrap = document.getElementById('ocr-progress-wrap');
  const txt = document.getElementById('ocr-progress-text');
  const pct = document.getElementById('ocr-progress-pct');
  const bar = document.getElementById('ocr-progress-bar');
  const textarea = document.getElementById('ocr-paste-textarea');

  wrap.classList.remove('hidden');
  txt.textContent = 'Đang tải bộ nhận diện chữ (OCR)...';
  pct.textContent = '5%';
  bar.style.width = '5%';

  try {
    const Tesseract = await loadTesseractCDN();
    txt.textContent = 'Đang nhận diện chữ trên ảnh bảng đáp án...';
    const result = await Tesseract.recognize(file, 'vie+eng', {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          const p = Math.max(10, Math.round(m.progress * 100));
          pct.textContent = `${p}%`;
          bar.style.width = `${p}%`;
          txt.textContent = `Đang nhận diện bảng đáp án (${p}%)...`;
        }
      }
    });

    const extracted = String(result?.data?.text || '').trim();
    if (!extracted) {
      txt.textContent = 'Không nhận diện được chữ rõ nét trên ảnh. Vui lòng chụp gần hơn, đủ ánh sáng và không bị nghiêng.';
      return;
    }

    textarea.value = extracted;
    pct.textContent = '100%';
    bar.style.width = '100%';
    txt.textContent = 'Đã nhận diện chữ thành công. Vui lòng kiểm tra lại bên dưới rồi bấm "Áp dụng vào kỳ thi".';
    updateOcrParsePreview();
    playBeep(false);
  } catch (err) {
    console.error(err);
    txt.textContent = `Không thể nhận diện chữ: ${err.message || 'Vui lòng kiểm tra kết nối mạng và thử lại.'}`;
    pct.textContent = '0%';
    bar.style.width = '0%';
    showToast('Không thể nhận diện chữ trên ảnh. Vui lòng kiểm tra kết nối mạng và thử lại.');
  }
}

function applyOcrParsedKeys() {
  const exam = getActiveExam();
  const textarea = document.getElementById('ocr-paste-textarea');
  if (!exam || !textarea) return;

  const fallbackCode = getActiveExamCode(exam) || '101';
  const parsed = parseSmartAnswerText(textarea.value, fallbackCode, exam.scoringConfig);
  const codes = Object.keys(parsed);
  if (codes.length === 0) {
    showToast('Chưa nhận diện được đáp án hợp lệ. Vui lòng kiểm tra lại định dạng chuỗi đáp án.');
    return;
  }

  for (const code of codes) {
    const prev = exam.answerKeys[code] || createEmptyAnswerKey();
    exam.answerKeys[code] = {
      part1: { ...prev.part1, ...parsed[code].part1 },
      part2: { ...prev.part2, ...parsed[code].part2 },
      part3: { ...prev.part3, ...parsed[code].part3 }
    };
  }

  exam.activeExamCode = codes[0];
  state.activeCodeByExam[exam.id] = codes[0];
  saveState();
  renderAnswerKeysSection(exam);
  document.getElementById('ocr-paste-key-modal')?.classList.add('hidden');
  showToast(`Đã điền tự động đáp án cho ${codes.length} mã đề (${codes.join(', ')})!`);
}

function parseSingleCodeTokens(tokens, cfg) {
  const key = createEmptyAnswerKey();
  let idx = 0;
  for (let q = 1; q <= cfg.part1.activeCount && idx < tokens.length; q++) {
    const t = tokens[idx++].toUpperCase();
    if (['A', 'B', 'C', 'D'].includes(t)) key.part1[q] = t;
  }
  const subs = ['a', 'b', 'c', 'd'];
  for (let q = 1; q <= cfg.part2.activeCount && idx < tokens.length; q++) {
    const token = tokens[idx].trim();
    const compact = token.replace(/[\s\-/,;]+/g, '');
    if (compact.length === 4 && [...compact].every((ch) => normalizeTrueFalseValue(ch))) {
      key.part2[q] = {
        a: normalizeTrueFalseValue(compact[0]),
        b: normalizeTrueFalseValue(compact[1]),
        c: normalizeTrueFalseValue(compact[2]),
        d: normalizeTrueFalseValue(compact[3])
      };
      idx++;
    } else {
      key.part2[q] = {};
      for (const sub of subs) {
        if (idx >= tokens.length) break;
        key.part2[q][sub] = normalizeTrueFalseValue(tokens[idx++]);
      }
    }
  }
  for (let q = 1; q <= cfg.part3.activeCount && idx < tokens.length; q++) {
    key.part3[q] = tokens[idx++].trim();
  }
  return key;
}

function handleApplyExcelPaste() {
  const exam = getActiveExam();
  if (!exam) return;
  const rawText = document.getElementById('excel-paste-input').value.trim();
  if (!rawText) return showToast('Vui lòng dán nội dung đáp án vào khung trước khi áp dụng.');

  const mode = document.querySelector('input[name="paste-mode"]:checked')?.value || 'single';
  const cfg = exam.scoringConfig;

  if (mode === 'single') {
    const activeCode = getActiveExamCode(exam);
    if (!activeCode) return showToast('Vui lòng thêm ít nhất 1 mã đề trước khi nhập đáp án.');
    const tokens = rawText.split(/[\t\n\r\s;]+/).map((s) => s.trim()).filter(Boolean);
    exam.answerKeys[activeCode] = parseSingleCodeTokens(tokens, cfg);
    saveState();
    renderAnswerKeysSection(exam);
    document.getElementById('excel-paste-panel').classList.add('hidden');
    showToast(`Đã cập nhật đáp án cho mã đề ${activeCode}.`);
    return;
  }

  const lines = rawText.split(/\r?\n/).map((line) => line.split('\t').map((c) => c.trim())).filter((row) => row.some((c) => c !== ''));
  if (lines.length < 2) return showToast('Cần ít nhất 2 dòng: dòng 1 là mã đề, từ dòng 2 là đáp án.');

  const headerRow = lines[0];
  const startCol = /^câu|^stt|^$/i.test(headerRow[0]) ? 1 : 0;
  let importedCount = 0;

  for (let c = startCol; c < headerRow.length; c++) {
    const code = headerRow[c].replace(/^mã\s*đề\s*/i, '').trim();
    if (!code) continue;
    const colTokens = [];
    for (let r = 1; r < lines.length; r++) {
      const cell = (lines[r][c] || '').trim();
      if (cell) colTokens.push(cell);
    }
    exam.answerKeys[code] = parseSingleCodeTokens(colTokens, cfg);
    state.activeCodeByExam[exam.id] = code;
    importedCount++;
  }

  saveState();
  renderAnswerKeysSection(exam);
  document.getElementById('excel-paste-panel').classList.add('hidden');
  showToast(`Đã nhập đáp án cho ${importedCount} mã đề từ Excel.`);
}

async function handleExcelKeyFile(file) {
  const exam = getActiveExam();
  if (!exam) return;
  const cfg = exam.scoringConfig;
  try {
    const parsed = await readAnswerKeyFile(file, {
      part1: cfg.part1.activeCount, part2: cfg.part2.activeCount, part3: cfg.part3.activeCount
    });
    const codes = [];
    for (const [rawCode, key] of Object.entries(parsed)) {
      // Đáp án ghi 0801 còn phiếu chỉ có 3 cột mã đề (801)
      const cols = getTemplate(exam.templateId).sections?.examCode?.cols || 3;
      const code = (rawCode.length > cols ? rawCode.replace(/^0+(?=\d{3})/, '') : rawCode) || getActiveExamCode(exam);
      if (!code) return showToast('File không ghi mã đề. Hãy thêm 1 mã đề trước rồi tải lại.');
      exam.answerKeys[code] = key;
      codes.push(code);
    }
    if (!codes.length) return showToast('Không tìm thấy đáp án. Cột 1 là số câu, các cột sau là từng mã đề.');
    exam.activeExamCode = codes[0];
    state.activeCodeByExam[exam.id] = codes[0];
    saveState();
    renderAnswerKeysSection(exam);
    const n = (k, p) => Object.keys(k[p]).length;
    const first = exam.answerKeys[codes[0]];
    showToast(`Đã nhập ${codes.length} mã đề (${codes.join(', ')}). Mã ${codes[0]}: P.I ${n(first, 'part1')}, P.II ${n(first, 'part2')}, P.III ${n(first, 'part3')} câu.`);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Không đọc được file. Hãy lưu lại thành .xlsx rồi thử lại.');
  }
}

function renderRosterTable(exam) {
  if (!exam) return;
  const roster = exam.roster || [];
  document.getElementById('badge-student-count').textContent = roster.length;
  const query = (document.getElementById('roster-search')?.value || '').trim().toLowerCase();
  const filtered = query
    ? roster.filter((st) => st.sbd.toLowerCase().includes(query) || st.name.toLowerCase().includes(query) || (st.className || '').toLowerCase().includes(query))
    : roster;

  const tbody = document.getElementById('roster-table-body');
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="py-6 text-center text-xs text-slate-400">${roster.length === 0 ? 'Chưa có danh sách lớp.' : 'Không tìm thấy thí sinh.'}</td></tr>`;
    return;
  }
  tbody.innerHTML = filtered
    .map((st) => `<tr class="hover:bg-slate-50/70"><td class="py-2.5 px-3 font-mono font-semibold text-slate-800">${escapeHtml(st.sbd)}</td><td class="py-2.5 px-3 text-slate-800">${escapeHtml(st.name)}</td><td class="py-2.5 px-3 text-slate-500">${escapeHtml(st.className || '')}</td><td class="py-2.5 px-3 text-right"><button type="button" data-del-sbd="${escapeHtml(st.sbd)}" data-del-class="${escapeHtml(st.className || '')}" class="text-xs text-rose-600 hover:underline">Xóa</button></td></tr>`)
    .join('');
}


async function handleRosterFile(file) {
  const exam = getActiveExam();
  if (!exam) return;
  try {
    const imported = await readRosterFile(file);
    if (!imported.length) {
      return showToast('Không tìm thấy học sinh nào. Hãy giữ 3 cột: SBD | Họ và tên | Lớp.');
    }
    const mapByKey = new Map((exam.roster || []).map((st) => [rosterEntryKey(st.className, st.sbd), st]));
    for (const st of imported) mapByKey.set(rosterEntryKey(st.className, st.sbd), st);
    exam.roster = Array.from(mapByKey.values()).sort((a, b) =>
      String(a.className || '').localeCompare(String(b.className || ''), 'vi', { numeric: true }) ||
      String(a.sbd || '').localeCompare(String(b.sbd || ''), 'vi', { numeric: true })
    );
    refreshAllDuplicateWarnings(exam);
    saveState();
    renderRosterTable(exam);
    renderGradeClassBar(exam);
    renderScoresDashboard();
    showToast(`Đã nhập/cập nhật ${imported.length} thí sinh từ tệp ${file.name}.`);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Không đọc được tệp danh sách. Hãy lưu thành .xlsx hoặc .csv rồi thử lại.');
  }
}

function handleImportRoster() {
  const exam = getActiveExam();
  if (!exam) return;
  const raw = document.getElementById('roster-paste-input').value.trim();
  if (!raw) return showToast('Vui lòng dán danh sách thí sinh vào khung trước khi nhập.');

  const mapByKey = new Map((exam.roster || []).map((st) => [rosterEntryKey(st.className, st.sbd), st]));
  let added = 0;
  raw.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const parts = trimmed.includes('\t') ? trimmed.split('\t') : trimmed.split(/[;,|]/);
    const sbd = (parts[0] || '').trim();
    const name = (parts[1] || '').trim();
    const className = (parts[2] || '').trim();
    if (!sbd || /^sbd$/i.test(sbd)) return;
    mapByKey.set(rosterEntryKey(className, sbd), { sbd, name: name || '(Chưa rõ tên)', className });
    added++;
  });

  exam.roster = Array.from(mapByKey.values()).sort((a, b) =>
    String(a.className || '').localeCompare(String(b.className || ''), 'vi', { numeric: true }) ||
    String(a.sbd || '').localeCompare(String(b.sbd || ''), 'vi', { numeric: true })
  );
  refreshAllDuplicateWarnings(exam);
  saveState();
  document.getElementById('roster-paste-input').value = '';
  renderRosterTable(exam);
  renderGradeClassBar(exam);
  renderScoresDashboard();
  showToast(`Đã nhập/cập nhật ${added} thí sinh.`);
}

// ============================================================================
// 5. TAB 2: CHẤM BÀI OMR + CHẾ ĐỘ 1 MÃ ĐỀ + DEBUG GRID + CAMERA
// ============================================================================

function findStudentInfo(exam, sbd, preferredClass = '') {
  const clean = String(sbd || '').trim();
  const prefCls = String(preferredClass || '').trim();
  if (!clean) return { name: 'Chưa rõ tên', className: prefCls };
  const roster = exam.roster || [];
  const pool = prefCls
    ? roster.filter((st) => normClassKey(st.className) === normClassKey(prefCls))
    : roster;

  const exact = pool.find((st) => String(st.sbd || '').trim() === clean);
  if (exact) return { name: exact.name, className: exact.className || prefCls };

  const targetNorm = normSbd(clean);
  const looseMatches = targetNorm
    ? pool.filter((st) => normSbd(st.sbd) === targetNorm)
    : [];
  if (looseMatches.length === 1) {
    return { name: looseMatches[0].name, className: looseMatches[0].className || prefCls };
  }
  return { name: 'Ngoài danh sách', className: prefCls };
}

function recomputeRecord(exam, record) {
  const tpl = getTemplate(exam.templateId);
  const singleMode = Boolean(exam.singleExamCodeMode);
  const graded = gradeExam(
    { sbd: record.sbd, examCode: record.examCode, answers: record.answers },
    exam.answerKeys,
    exam.scoringConfig,
    tpl,
    { singleExamCodeMode: singleMode, fallbackExamCode: getActiveExamCode(exam) }
  );

  const targetClass = String(record.className || '').trim();
  const info = findStudentInfo(exam, record.sbd, targetClass);
  record.status = graded.status;
  record.resolvedExamCode = graded.resolvedExamCode || record.examCode;
  if (singleMode && graded.resolvedExamCode) {
    record.examCode = graded.resolvedExamCode;
  }
  record.mcqScore = graded.totalScore;
  const rawEssay = record.essayScore;
  const essayNum = (rawEssay != null && rawEssay !== '' && Number.isFinite(Number(rawEssay)))
    ? Math.max(0, Math.round(Number(rawEssay) * 100) / 100)
    : null;
  record.essayScore = essayNum;
  record.totalScore = Math.round((graded.totalScore + (essayNum || 0)) * 100) / 100;
  record.maxScore = graded.maxScore;
  record.part1 = graded.part1;
  record.part2 = graded.part2;
  record.part3 = graded.part3;
  record.className = targetClass || info.className || '';
  record.studentName = String(record.manualStudentName || '').trim() || info.name;

  const smartWarnings = [];
  if (!singleMode && graded.status === 'MISSING_EXAM_CODE') {
    smartWarnings.push(`Sai mã đề: Mã đề "${record.examCode || 'trống'}" chưa có đáp án trong kỳ thi này — hãy sửa lại mã đề hoặc bổ sung đáp án.`);
  }
  const recClsKey = normClassKey(record.className);
  const recNormSbd = normSbd(record.sbd);
  const dupCount = recNormSbd
    ? (exam.results || []).filter(
        (r) => r.id !== record.id && normSbd(r.sbd) === recNormSbd && normClassKey(r.className) === recClsKey
      ).length
    : 0;
  if (dupCount > 0) {
    const clsNote = record.className ? ` trong lớp ${record.className}` : '';
    smartWarnings.push(`Trùng số báo danh: SBD "${record.sbd}" đã xuất hiện${clsNote} — hãy kiểm tra, xóa bản thừa hoặc đổi lớp nếu quét nhầm.`);
  }
  if (!record.fiducialsFound) {
    smartWarnings.push('Chưa nhận diện đủ 4 ô vuông định vị góc — hãy bật Lưới căn chỉnh để kiểm tra độ khớp tọa độ.');
  }
  const doubleCount =
    Object.keys(record.doubleFlags?.part1 || {}).length +
    Object.keys(record.doubleFlags?.part2 || {}).length +
    Object.keys(record.doubleFlags?.part3 || {}).length;
  if (doubleCount > 0) {
    smartWarnings.push(`Phát hiện ${doubleCount} vị trí tô đúp hoặc tô mờ (viền tím nét đứt) — hãy bấm trực tiếp vào ô trên ảnh để xác nhận.`);
  }

  if (record.betterTemplateId && record.betterTemplateId !== exam.templateId) {
    smartWarnings.push(`Có thể chọn nhầm mẫu phiếu: bài này khớp "${getTemplate(record.betterTemplateId).shortName}" hơn. Đổi mẫu ở mục Kỳ thi rồi chấm lại.`);
  }
  if (record.flashMismatch) {
    smartWarnings.push('Ảnh chụp thường và ảnh chụp có flash cho đáp án khác nhau — hãy kiểm tra lại các ô tô trên phiếu.');
  }

  // Cảnh báo đã được xác nhận thì ẩn; cảnh báo mới phát sinh sau đó vẫn hiện
  const open = smartWarnings.filter((w) => !record.confirmedWarnings?.includes(w));
  record.smartWarnings = open;
  record.needsReview = open.length > 0;
  return record;
}

function refreshAllDuplicateWarnings(exam) {
  (exam.results || []).forEach((r) => recomputeRecord(exam, r));
}

function loadImageElementFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = (err) => { URL.revokeObjectURL(url); reject(err); };
    img.src = url;
  });
}

function loadImageElementFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
}

let manualCropState = null;

function drawManualCropCanvas() {
  if (!manualCropState) return;
  const canvas = document.getElementById('manual-crop-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const { imgEl, corners, activeIdx } = manualCropState;
  const W = canvas.width;
  const H = canvas.height;

  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(imgEl, 0, 0, W, H);

  // Lớp tối nhẹ xung quanh vùng phiếu
  ctx.save();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.beginPath();
  ctx.moveTo(corners[0].x * W, corners[0].y * H);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x * W, corners[i].y * H);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Vẽ lại ảnh sắc nét bên trong vùng 4 góc
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(corners[0].x * W, corners[0].y * H);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x * W, corners[i].y * H);
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(imgEl, 0, 0, W, H);
  ctx.restore();

  // Đường viền xanh lá nối 4 góc
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(corners[0].x * W, corners[0].y * H);
  for (let i = 1; i < 4; i++) ctx.lineTo(corners[i].x * W, corners[i].y * H);
  ctx.closePath();
  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 3;
  ctx.stroke();

  const labels = ['TL', 'TR', 'BR', 'BL'];
  for (let i = 0; i < 4; i++) {
    const cx = corners[i].x * W;
    const cy = corners[i].y * H;
    const isAct = activeIdx === i;
    ctx.beginPath();
    ctx.arc(cx, cy, isAct ? 22 : 18, 0, Math.PI * 2);
    ctx.fillStyle = isAct ? 'rgba(245, 158, 11, 0.92)' : 'rgba(16, 185, 129, 0.92)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(labels[i], cx, cy);
  }
  ctx.restore();
}

function openManualCropModal(imgEl, sourceLabel, existingRecordId = null) {
  const modal = document.getElementById('manual-crop-modal');
  const canvas = document.getElementById('manual-crop-canvas');
  const sub = document.getElementById('manual-crop-subtitle');
  if (!modal || !canvas) return;

  const natW = imgEl.naturalWidth || imgEl.width || 1000;
  const natH = imgEl.naturalHeight || imgEl.height || 1414;
  const maxSide = 720;
  const scale = Math.min(1, maxSide / Math.max(natW, natH));
  canvas.width = Math.max(200, Math.round(natW * scale));
  canvas.height = Math.max(200, Math.round(natH * scale));

  manualCropState = {
    imgEl,
    sourceLabel,
    existingRecordId,
    activeIdx: -1,
    corners: [
      { x: 0.08, y: 0.06 },
      { x: 0.92, y: 0.06 },
      { x: 0.92, y: 0.94 },
      { x: 0.08, y: 0.94 }
    ]
  };

  if (sub) {
    sub.textContent = `Ảnh "${sourceLabel}" chưa nhận diện đủ 4 góc định vị — hãy kéo 4 nút tròn vào đúng 4 ô vuông đen rồi bấm Căn phẳng & Chấm ngay.`;
  }
  modal.classList.remove('hidden');
  drawManualCropCanvas();
}

function closeManualCropModal() {
  manualCropState = null;
  document.getElementById('manual-crop-modal')?.classList.add('hidden');
}

async function applyManualCropAndGrade() {
  if (!manualCropState) return;
  const exam = getActiveExam();
  if (!exam) return;

  const { imgEl, corners, sourceLabel, existingRecordId } = manualCropState;
  const tpl = getTemplate(exam.templateId);

  try {
    const omr = await processSheetImageWithManualCorners(imgEl, corners, tpl);
    const resultId = existingRecordId || `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await persistSheetImage(resultId, omr.warpedDataUrl);

    const recordData = {
      id: resultId,
      sourceLabel,
      gradedAt: new Date().toISOString(),
      fiducialsFound: true,
      rotatedDegrees: omr.rotatedDegrees || 0,
      sbd: omr.sbd,
      examCode: (existingRecordId && !tpl.sections?.examCode && exam.results?.find((r) => r.id === existingRecordId)?.examCode) || getGradingCode(exam) || omr.examCode,
      className: existingRecordId ? (exam.results?.find((r) => r.id === existingRecordId)?.className ?? (exam.activeClass || '')) : (exam.activeClass || ''),
      answers: omr.answers,
      part3Cols: omr.part3Cols,
      doubleFlags: omr.doubleFlags,
      doubleBubbleIds: omr.doubleBubbleIds || [],
      questionStatuses: omr.questionStatuses,
      issues: omr.issues || []
    };

    exam.results = exam.results || [];
    const idx = exam.results.findIndex((r) => r.id === resultId);
    if (idx >= 0) {
      exam.results[idx] = { ...exam.results[idx], ...recordData };
    } else {
      exam.results.unshift(recordData);
    }

    refreshAllDuplicateWarnings(exam);
    saveState();
    activeResultId = resultId;
    closeManualCropModal();
    renderReviewQueue();
    renderScoresDashboard();
    await openResultInViewer(resultId);
    playBeep(false);
    showToast('Đã căn phẳng 4 góc thủ công và chấm điểm thành công!');
  } catch (err) {
    console.error(err);
    showToast(`Không thể căn phẳng thủ công: ${err.message}`);
  }
}

function bindManualCropCanvasEvents() {
  const canvas = document.getElementById('manual-crop-canvas');
  if (!canvas) return;

  const getNormPoint = (clientX, clientY) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0.01, Math.min(0.99, (clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0.01, Math.min(0.99, (clientY - rect.top) / Math.max(1, rect.height)))
    };
  };

  const startDrag = (clientX, clientY) => {
    if (!manualCropState) return;
    const pt = getNormPoint(clientX, clientY);
    let bestIdx = -1;
    let bestDist = 0.14;
    manualCropState.corners.forEach((c, i) => {
      const d = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    });
    manualCropState.activeIdx = bestIdx;
    drawManualCropCanvas();
  };

  const moveDrag = (clientX, clientY) => {
    if (!manualCropState || manualCropState.activeIdx < 0) return;
    const pt = getNormPoint(clientX, clientY);
    manualCropState.corners[manualCropState.activeIdx] = pt;
    drawManualCropCanvas();
  };

  const endDrag = () => {
    if (!manualCropState) return;
    manualCropState.activeIdx = -1;
    drawManualCropCanvas();
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture?.(e.pointerId);
    startDrag(e.clientX, e.clientY);
  });
  canvas.addEventListener('pointermove', (e) => moveDrag(e.clientX, e.clientY));
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
}

async function gradeSourceElement(sourceEl, sourceLabel = 'Phiếu chụp', speakResult = false, promptManualOnMiss = false, options = {}) {
  const exam = getActiveExam();
  if (!exam) return null;
  await ensureOpenCVLoaded();
  const tpl = getTemplate(exam.templateId);
  const omr = options?.precomputedOmr || await processSheetImage(sourceEl, tpl);

  // Không chắc 4 góc hoặc phiếu quá nhỏ thì không chấm, không lưu
  if (omr.perspectiveFallback && !(sourceEl instanceof HTMLImageElement)) {
    showToast(omr.rejectReason || 'Chụp lại: thẳng hơn / gần hơn');
    return null;
  }

  if (omr.perspectiveFallback && !promptManualOnMiss) {
    showToast(`${sourceLabel}: ${omr.rejectReason || 'Chụp lại: thẳng hơn / gần hơn'}`);
    return null;
  }
  if (omr.perspectiveFallback && sourceEl instanceof HTMLImageElement) {
    openManualCropModal(sourceEl, sourceLabel, null);
    showToast(omr.rejectReason || 'Chụp lại: thẳng hơn / gần hơn');
    return null;
  }

  const resultId = `res_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  await persistSheetImage(resultId, omr.warpedDataUrl);

  if (omr.betterTemplateId) {
    showToast(`Có thể chọn nhầm mẫu phiếu. Bài này khớp "${getTemplate(omr.betterTemplateId).shortName}" hơn.`);
  }

  const record = {
    id: resultId,
    sourceLabel,
    gradedAt: new Date().toISOString(),
    fiducialsFound: omr.fiducialsFound,
    rotatedDegrees: omr.rotatedDegrees,
    sbd: omr.sbd,
    examCode: getGradingCode(exam) || omr.examCode,
    className: exam.activeClass || '',
    answers: omr.answers,
    part3Cols: omr.part3Cols,
    doubleFlags: omr.doubleFlags,
    doubleBubbleIds: omr.doubleBubbleIds || [],
    questionStatuses: omr.questionStatuses,
    issues: omr.issues || [],
    betterTemplateId: omr.betterTemplateId || null,
    ...(options?.flashMismatch ? { flashMismatch: true } : {})
  };

  exam.results = exam.results || [];
  exam.results.unshift(record);
  refreshAllDuplicateWarnings(exam);
  saveState();

  activeResultId = record.id;
  renderGradeClassBar(exam);
  renderReviewQueue();
  renderScoresDashboard();
  await openResultInViewer(record.id);

  if (speakResult) speakScoreVietnamese(record);
  else if (promptManualOnMiss && document.getElementById('toggle-read-wrong')?.checked) readWrongAnswers(record);
  return record;
}

async function processBatchFiles(fileList) {
  const images = Array.from(fileList).filter((f) => f && f.type && f.type.startsWith('image/'));
  if (images.length === 0) return showToast('Không tìm thấy tệp ảnh hợp lệ (JPG, PNG). Vui lòng chọn lại.');

  try {
    await ensureOpenCVLoaded();
  } catch {
    return showToast('Bộ xử lý nhận diện ảnh chưa sẵn sàng. Vui lòng tải lại trang và thử lại.');
  }

  const wrap = document.getElementById('batch-progress-wrap');
  const label = document.getElementById('batch-progress-label');
  const pctEl = document.getElementById('batch-progress-pct');
  const bar = document.getElementById('batch-progress-bar');

  wrap.classList.remove('hidden');
  let done = 0;
  let reviewCount = 0;

  for (const file of images) {
    label.textContent = `Đang chấm ${done + 1}/${images.length} bài: ${file.name}`;
    try {
      const imgEl = await loadImageElementFromFile(file);
      const rec = await gradeSourceElement(imgEl, file.name, false, images.length === 1);
      if (rec?.needsReview) reviewCount++;
    } catch (err) {
      console.error('Lỗi chấm ảnh:', file.name, err);
    }
    done++;
    const pct = Math.round((done / images.length) * 100);
    label.textContent = `Đã chấm ${done}/${images.length} bài`;
    pctEl.textContent = `${pct}%`;
    bar.style.width = `${pct}%`;
    await new Promise((r) => setTimeout(r, 30));
  }

  playBeep(reviewCount > 0);
  showToast(reviewCount > 0 ? `Đã chấm ${done} bài (${reviewCount} bài cần kiểm tra lại).` : `Đã chấm xong ${done}/${images.length} bài!`);
}

async function collectDroppedFiles(dataTransfer) {
  const files = [];
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const readEntry = (entry) =>
    new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((f) => { if (f.type.startsWith('image/')) files.push(f); resolve(); }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () => {
          reader.readEntries(async (entries) => {
            if (!entries.length) return resolve();
            for (const child of entries) await readEntry(child);
            readBatch();
          }, () => resolve());
        };
        readBatch();
      } else resolve();
    });

  if (items.length > 0 && typeof items[0].webkitGetAsEntry === 'function') {
    for (const item of items) {
      const entry = item.webkitGetAsEntry();
      if (entry) await readEntry(entry);
    }
    return files;
  }
  return Array.from(dataTransfer.files || []).filter((f) => f.type.startsWith('image/'));
}

function syncDebugSlidersFromDraft() {
  const sec = document.getElementById('debug-section-select').value;
  const cal = { ...DEFAULT_SECTION_CALIBRATION, ...(draftCalibration[sec] || {}) };
  ['offsetX', 'offsetY', 'scaleX', 'scaleY'].forEach((prop) => {
    const slider = document.getElementById(`slider-${prop}`);
    const valEl = document.getElementById(`val-${prop}`);
    if (slider) slider.value = cal[prop];
    if (valEl) valEl.textContent = Number(cal[prop]).toFixed(3);
  });
}

function loadDraftCalibrationForActiveExam() {
  const exam = getActiveExam();
  if (!exam) return;
  draftCalibration = JSON.parse(JSON.stringify(getTemplateCalibration(exam.templateId) || {}));
  syncDebugSlidersFromDraft();
}

async function startCamera(overrideDeviceId = null) {
  try {
    await ensureOpenCVLoaded();
  } catch {
    return showToast('Bộ xử lý nhận diện ảnh chưa sẵn sàng. Vui lòng tải lại trang và thử lại.');
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    return showToast('Trình duyệt chưa hỗ trợ camera trực tiếp (cần mở qua kết nối bảo mật HTTPS). Bạn có thể dùng nút "Chụp ảnh (Điện thoại)" ở mục Tải ảnh.');
  }
  const wideMode = Boolean(document.getElementById('toggle-wide-camera')?.checked);
  const targetDeviceId = overrideDeviceId !== null ? overrideDeviceId : getSavedCameraLensId();
  const baseVideo = wideMode
    ? { width: { ideal: 1600 }, height: { ideal: 1200 }, aspectRatio: { ideal: 4 / 3 } }
    : { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } };
  const videoConstraints = targetDeviceId
    ? { ...baseVideo, deviceId: { exact: targetDeviceId } }
    : { ...baseVideo, facingMode: { ideal: 'environment' } };
  try {
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch {
      // Nếu deviceId đã lưu không còn hợp lệ, tự quay về camera sau mặc định
      setSavedCameraLensId('');
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { ...baseVideo, facingMode: { ideal: 'environment' } },
        audio: false
      });
    }
    const video = document.getElementById('camera-video');
    video.srcObject = cameraStream;
    await video.play();
    document.getElementById('btn-start-camera').classList.add('hidden');
    document.getElementById('btn-stop-camera').classList.remove('hidden');
    document.getElementById('btn-manual-snap').disabled = false;
    stableStartTime = null;
    lastStableCorners = null;
    lastCornerSeenTs = 0;
    keepScreenOn();
    const track = cameraStream.getVideoTracks()[0];
    torchSupported = Boolean(track.getCapabilities?.().torch);
    torchIsOn = false;
    userManuallyToggledTorch = false;
    torchAutoTurnedOn = false;
    isProbingTorchBrightness = false;
    lastTorchBrightProbeTs = 0;
    torchProbeSeq++;
    lowLightStreak = 0;
    lastLightCheckTs = 0;
    document.getElementById('btn-torch').classList.toggle('hidden', !torchSupported);
    // Nếu bật Cam góc rộng và phần cứng hỗ trợ hạ zoom (< 1.0x như 0.5x/0.6x), tự áp dụng ngay
    const caps = track.getCapabilities?.();
    if (wideMode && caps?.zoom && typeof caps.zoom.min === 'number' && caps.zoom.min < 1) {
      track.applyConstraints({ advanced: [{ zoom: caps.zoom.min }] }).catch(() => {});
    } else if (!wideMode && caps?.zoom && typeof caps.zoom.min === 'number' && caps.zoom.min <= 1 && caps.zoom.max >= 1) {
      track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
    }
    refreshRearCameraDevices(track);
    resetCameraIdleTimer();
    runCameraDetectionLoop();
    scrollToCameraStage();
  } catch {
    showToast('Không thể mở camera. Vui lòng cấp quyền camera cho trình duyệt trong phần cài đặt rồi thử lại.');
  }
}

function stopCamera(statusText = 'Nhấn "Bật camera" để bắt đầu quét phiếu') {
  clearCameraIdleTimer();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  dupPending = null;
  document.getElementById('dup-prompt')?.classList.add('hidden');
  torchSupported = false;
  torchIsOn = false;
  userManuallyToggledTorch = false;
  torchAutoTurnedOn = false;
  isProbingTorchBrightness = false;
  lastTorchBrightProbeTs = 0;
  torchProbeSeq++;
  lowLightStreak = 0;
  lastLightCheckTs = 0;
  document.getElementById('btn-switch-lens')?.classList.add('hidden');
  const torch = document.getElementById('btn-torch');
  if (torch) {
    torch.classList.add('hidden');
    torch.setAttribute('aria-pressed', 'false');
    torch.textContent = 'Bật đèn flash';
  }
  cameraPaused = false;
  waitForSheetRemoval = false;
  document.getElementById('btn-resume-scan')?.classList.add('hidden');
  document.getElementById('btn-last-result')?.classList.add('hidden');
  if (cameraLoopRaf) cancelAnimationFrame(cameraLoopRaf);
  cameraLoopRaf = null;
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  const video = document.getElementById('camera-video');
  if (video) video.srcObject = null;
  document.getElementById('btn-start-camera')?.classList.remove('hidden');
  document.getElementById('btn-stop-camera')?.classList.add('hidden');
  const snapBtn = document.getElementById('btn-manual-snap');
  if (snapBtn) snapBtn.disabled = true;
  document.getElementById('camera-stability-bar-wrap')?.classList.add('hidden');
  const pill = document.getElementById('camera-status-pill');
  if (pill && typeof statusText === 'string') pill.textContent = statusText;
}

const CORNER_LABELS_VI = ['Trên-Trái', 'Trên-Phải', 'Dưới-Phải', 'Dưới-Trái'];

function drawCameraViewfinder(overlayCanvas, partialCorners, foundAll, stabilityRatio) {
  const rect = overlayCanvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }
  const ctx = overlayCanvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);

  const pad = Math.round(w * 0.08);
  const len = Math.round(w * 0.085);
  const guideAnchors = [
    { x: pad, y: pad, dx: 1, dy: 1 },
    { x: w - pad, y: pad, dx: -1, dy: 1 },
    { x: w - pad, y: h - pad, dx: -1, dy: -1 },
    { x: pad, y: h - pad, dx: 1, dy: -1 }
  ];

  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    const g = guideAnchors[i];
    const hasCorner = Boolean(partialCorners && partialCorners[i]);
    ctx.strokeStyle = hasCorner ? '#10b981' : 'rgba(248, 113, 113, 0.85)';
    ctx.setLineDash(hasCorner ? [] : [5, 4]);
    ctx.beginPath();
    ctx.moveTo(g.x, g.y + g.dy * len);
    ctx.lineTo(g.x, g.y);
    ctx.lineTo(g.x + g.dx * len, g.y);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Vẽ 4 khung xanh lá AR bám trực tiếp từng ô vuông đen định vị đã bắt được
  if (partialCorners) {
    for (let i = 0; i < 4; i++) {
      const c = partialCorners[i];
      if (!c) continue;
      const cx = c.x * w;
      const cy = c.y * h;
      const boxW = Math.max(22, (c.bw || 0.04) * w * 1.9);
      const boxH = Math.max(22, (c.bh || 0.03) * h * 1.9);

      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.24)';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 3;
      ctx.strokeRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH);
      ctx.fillRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH);

      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#34d399';
      ctx.fill();
      ctx.restore();
    }
  }

  // Nối 4 góc thành khung tứ giác xanh lá khi bắt đủ 4/4 góc
  if (foundAll && partialCorners && partialCorners.every(Boolean)) {
    ctx.beginPath();
    ctx.moveTo(partialCorners[0].x * w, partialCorners[0].y * h);
    for (let i = 1; i < 4; i++) ctx.lineTo(partialCorners[i].x * w, partialCorners[i].y * h);
    ctx.closePath();
    ctx.fillStyle = stabilityRatio > 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(16, 185, 129, 0.08)';
    ctx.fill();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 3;
    ctx.stroke();
  }
}

let lastDetectTs = 0;
let lastCornerSeenTs = 0;
function runCameraDetectionLoop(ts = 0) {
  if (!cameraStream) return;
  const video = document.getElementById('camera-video');
  const overlay = document.getElementById('camera-overlay');
  const pill = document.getElementById('camera-status-pill');
  const stabWrap = document.getElementById('camera-stability-bar-wrap');
  const stabBar = document.getElementById('camera-stability-bar');

  const detectInterval = (lastCornerSeenTs && ts - lastCornerSeenTs < 1500) ? 110 : 240;
  if (ts - lastDetectTs >= detectInterval && !isCapturingNow && !cameraPaused) {
    lastDetectTs = ts;
    try {
    const camTpl = getTemplate(getActiveExam()?.templateId);
    const det = detectCornersOnVideoFrame(video, camTpl);
    if (det.foundCount > 0) lastCornerSeenTs = ts;
    const autoTorchEnabled = document.getElementById('toggle-auto-torch')?.checked;
    const now = performance.now();
    if (autoTorchEnabled && torchSupported && !torchIsOn && !userManuallyToggledTorch && !isProbingTorchBrightness && ts - lastLightCheckTs >= 400) {
      lastLightCheckTs = ts;
      const avgLight = sampleVideoBrightness(video);
      if ((!det.found && avgLight < 72) || avgLight < 58) {
        lowLightStreak++;
        if (lowLightStreak >= 3) {
          lowLightStreak = 0;
          setCameraTorch(true, { isAuto: true }).then((ok) => {
            if (ok) showToast('Ánh sáng yếu — đã tự bật đèn flash để quét rõ bài.');
          });
        }
      } else {
        lowLightStreak = 0;
      }
    } else if (
      autoTorchEnabled &&
      torchSupported &&
      torchIsOn &&
      torchAutoTurnedOn &&
      !userManuallyToggledTorch &&
      !isProbingTorchBrightness &&
      !det.found &&
      det.foundCount === 0 &&
      !stableStartTime &&
      !isCapturingNow &&
      now - lastTorchBrightProbeTs >= AUTO_TORCH_PROBE_INTERVAL_MS
    ) {
      probeAmbientLightForAutoTorchOff(video);
    }
    const autoEnabled = document.getElementById('toggle-auto-capture')?.checked;

    // Phiếu phải rời khung ít nhất 600ms thì mới tự chụp bài kế tiếp
    if (waitForSheetRemoval) {
      if (frameChanged(video)) waitForSheetRemoval = false;
      if (det.found) sheetGoneSince = null;
      else if (!sheetGoneSince) sheetGoneSince = now;
      else if (now - sheetGoneSince >= 600) waitForSheetRemoval = false;
    }

    if (det.found && det.corners) {
      const drift = maxCornerDrift(det.corners, lastStableCorners);
      if (drift < 0.035) {
        if (!stableStartTime) stableStartTime = now;
      } else {
        stableStartTime = now;
      }
      lastStableCorners = det.corners;

      const heldMs = now - stableStartTime;
      const ratio = Math.min(1, heldMs / 500);
      drawCameraViewfinder(overlay, det.partialCorners, true, ratio);

      const problem = autoEnabled && !waitForSheetRemoval ? frameProblem(video) : null;
      if (problem) {
        stableStartTime = null;
        stabWrap.classList.add('hidden');
        pill.textContent = problem;
      } else if (autoEnabled && !waitForSheetRemoval && !isProbingTorchBrightness && now > autoCaptureCooldownUntil) {
        stabWrap.classList.remove('hidden');
        stabBar.style.width = `${Math.round(ratio * 100)}%`;
        pill.textContent = ratio >= 1 ? 'Đang chụp & chấm điểm...' : `Đã nhận đủ 4/4 góc — Giữ yên (${(heldMs / 1000).toFixed(1)}/0,5 giây)`;
        if (heldMs >= 500) {
          stableStartTime = null;
          autoCaptureCooldownUntil = now + 2600;
          snapAndGradeFromCamera();
        }
      } else {
        stabWrap.classList.add('hidden');
        pill.textContent = waitForSheetRemoval ? 'Đã chấm xong — Mời đặt phiếu trả lời kế tiếp' : 'Đã nhận đủ 4/4 góc — Bấm Chụp & Chấm ngay';
      }
    } else {
      stableStartTime = null;
      lastStableCorners = null;
      stabWrap.classList.add('hidden');
      drawCameraViewfinder(overlay, det.partialCorners, false, 0);
      const missingNames = (det.partialCorners || [])
        .map((c, idx) => (c ? null : CORNER_LABELS_VI[idx]))
        .filter(Boolean);
      pill.textContent = det.foundCount > 0
        ? `Đã nhận ${det.foundCount}/4 góc • Thiếu góc: ${missingNames.slice(0, 2).join(', ')}`
        : camTpl.tableCorners ? 'Đưa cả tờ phiếu (đủ 2 khung bảng) vào khung hình' : 'Đưa đủ 4 ô vuông đen ở 4 góc phiếu vào khung hình';
    }
    } catch (err) {
      console.error('Lỗi khung quét, bỏ qua khung này:', err);
      stableStartTime = null;
    }
  }
  cameraLoopRaf = requestAnimationFrame(runCameraDetectionLoop);
}

function getScoredPartLimits(exam) {
  const tpl = exam ? getTemplate(exam.templateId) : null;
  const lim = tpl?.defaultLimits || { part1: 40, part2: 0, part3: 0 };
  const cfg = exam?.scoringConfig || {};
  const p1Pts = cfg.part1?.pointsPerQuestion;
  const p1 = (p1Pts == null || Number(p1Pts) > 0) ? (cfg.part1?.activeCount ?? lim.part1 ?? 0) : 0;
  const p2Prog = cfg.part2?.progressivePoints;
  const p2HasPts = !p2Prog || Object.values(p2Prog).some((v) => Number(v) > 0);
  const p2 = p2HasPts ? (cfg.part2?.activeCount ?? lim.part2 ?? 0) : 0;
  const p3Pts = cfg.part3?.pointsPerQuestion;
  const p3 = (p3Pts == null || Number(p3Pts) > 0) ? (cfg.part3?.activeCount ?? lim.part3 ?? 0) : 0;
  return { p1, p2, p3 };
}

function countScoredDoubleFlags(omr, exam) {
  const { p1, p2, p3 } = getScoredPartLimits(exam);
  let count = 0;
  for (const k of Object.keys(omr.doubleFlags?.part1 || {})) {
    const q = Number(k);
    if (q >= 1 && q <= p1) count++;
  }
  for (const k of Object.keys(omr.doubleFlags?.part2 || {})) {
    const q = parseInt(k, 10);
    if (q >= 1 && q <= p2) count++;
  }
  for (const k of Object.keys(omr.doubleFlags?.part3 || {})) {
    const q = Number(k);
    if (q >= 1 && q <= p3) count++;
  }
  return count;
}

function isScoredQuestionIssue(msg, limits) {
  const m1 = /^P\.I\s+Câu\s+(\d+)/.exec(msg);
  if (m1) return Number(m1[1]) >= 1 && Number(m1[1]) <= limits.p1;
  const m2 = /^P\.II\s+Câu\s+(\d+)/.exec(msg);
  if (m2) return Number(m2[1]) >= 1 && Number(m2[1]) <= limits.p2;
  const m3 = /^P\.III\s+Câu\s+(\d+)/.exec(msg);
  if (m3) return Number(m3[1]) >= 1 && Number(m3[1]) <= limits.p3;
  return true;
}

function countOmrIssues(omr, exam) {
  if (!omr) return 999;
  const fixedCode = getGradingCode(exam);
  const limits = getScoredPartLimits(exam);
  const doubleCount = countScoredDoubleFlags(omr, exam);
  const sbdBad = !String(omr.sbd || '').trim() || (omr.issues || []).some((m) => m.startsWith('SBD '));
  const codeBad = !fixedCode && (!String(omr.examCode || '').trim() || (omr.issues || []).some((m) => m.startsWith('Mã đề ')));
  const extraIssues = (omr.issues || []).filter((m) => !(fixedCode && m.startsWith('Mã đề ')) && isScoredQuestionIssue(m, limits)).length;
  return doubleCount + (sbdBad ? 1 : 0) + (codeBad ? 1 : 0) + extraIssues;
}

function needsFlashRetry(omr, exam) {
  if (!omr || omr.perspectiveFallback) return false;
  const fixedCode = getGradingCode(exam);
  const hasDouble = countScoredDoubleFlags(omr, exam) > 0;
  const sbdBad = !String(omr.sbd || '').trim() || (omr.issues || []).some((m) => m.startsWith('SBD '));
  const codeBad = !fixedCode && (!String(omr.examCode || '').trim() || (omr.issues || []).some((m) => m.startsWith('Mã đề ')));
  return hasDouble || sbdBad || codeBad;
}

async function snapAndGradeFromCamera() {
  if (isCapturingNow || dupPending || !cameraStream) return;
  resetCameraIdleTimer();
  isCapturingNow = true;
  try {
    const video = document.getElementById('camera-video');
    const exam = getActiveExam();
    if (!exam) return;
    await ensureOpenCVLoaded();
    const tpl = getTemplate(exam.templateId);
    capturedFrame = frameThumb(video);

    let chosenOmr = await processSheetImage(video, tpl);
    if (chosenOmr.perspectiveFallback) {
      showToast(chosenOmr.rejectReason || 'Chụp lại: thẳng hơn / gần hơn');
      return;
    }

    let flashMismatch = false;
    const autoTorchEnabled = document.getElementById('toggle-auto-torch')?.checked;
    if (
      autoTorchEnabled &&
      torchSupported &&
      !torchIsOn &&
      !userManuallyToggledTorch &&
      cameraStream &&
      needsFlashRetry(chosenOmr, exam)
    ) {
      const prevTorchOn = torchIsOn;
      const prevAutoTurnedOn = torchAutoTurnedOn;
      let turnedOnForRetry = false;
      try {
        turnedOnForRetry = await setCameraTorch(true, { isAuto: true });
        if (turnedOnForRetry && cameraStream && !userManuallyToggledTorch) {
          const pill = document.getElementById('camera-status-pill');
          if (pill) pill.textContent = 'Đang bật flash chụp lại để đọc rõ hơn...';
          await new Promise((r) => setTimeout(r, 800));
          if (cameraStream && !userManuallyToggledTorch) {
            const flashOmr = await processSheetImage(video, tpl);
            if (flashOmr && !flashOmr.perspectiveFallback) {
              if (JSON.stringify(chosenOmr.answers) !== JSON.stringify(flashOmr.answers)) {
                flashMismatch = true;
              }
              if (countOmrIssues(flashOmr, exam) < countOmrIssues(chosenOmr, exam)) {
                chosenOmr = flashOmr;
              }
            }
          }
        }
      } finally {
        if (turnedOnForRetry && cameraStream && !userManuallyToggledTorch) {
          await setCameraTorch(prevTorchOn, { isAuto: true });
          torchAutoTurnedOn = prevAutoTurnedOn;
        }
      }
    }

    const record = await gradeSourceElement(
      video,
      `Camera ${new Date().toLocaleTimeString('vi-VN')}`,
      true,
      false,
      { precomputedOmr: chosenOmr, flashMismatch }
    );
    if (record) handleAfterCameraGrade(record);
  } catch (err) {
    console.error(err);
    showToast('Phiếu này chấm bị lỗi. Giữ máy lại hoặc bấm Chụp để thử lại.');
  } finally {
    isCapturingNow = false;
  }
}

function handleAfterCameraGrade(record) {
  waitForSheetRemoval = true;
  sheetGoneSince = null;

  const last = document.getElementById('btn-last-result');
  last.textContent = `${record.needsReview ? '[Cần kiểm tra] ' : ''}SBD ${record.sbd || '???'} • Mã đề ${record.examCode || '???'}: ${record.totalScore}/${record.maxScore} điểm (Bấm để xem chi tiết)`;
  last.dataset.id = record.id;
  last.classList.remove('hidden');

  // Chấm lại đúng tờ vừa rồi (cùng lớp, có SBD, kết quả y hệt) thì bỏ bản mới, không hỏi
  const recClsKey = normClassKey(record.className);
  const same = record.sbd
    ? (getActiveExam()?.results || []).find(
        (r) => r.id !== record.id && normClassKey(r.className) === recClsKey && normSbd(r.sbd) === normSbd(record.sbd)
          && r.examCode === record.examCode && JSON.stringify(r.answers) === JSON.stringify(record.answers)
      )
    : null;
  if (same) {
    deleteResults([record.id]);
    showToast('Phiếu này đã chấm rồi, không lưu thêm.');
    document.getElementById('btn-last-result').classList.add('hidden');
    return;
  }

  const sbd = String(record.sbd || '');
  const olds = sbd && !sbd.includes('?')
    ? (getActiveExam()?.results || []).filter((r) => r.id !== record.id && normSbd(r.sbd) === normSbd(record.sbd) && normClassKey(r.className) === recClsKey)
    : [];
  if (!olds.length) return finishCameraGrade(record);

  dupPending = { record, oldIds: olds.map((r) => r.id) };
  cameraPaused = true;
  const clsLabel = record.className ? ` (lớp ${record.className})` : '';
  document.getElementById('dup-text').textContent = `Số báo danh ${sbd}${clsLabel} đã có trong bảng điểm (bản cũ: ${olds[0].totalScore} điểm, bản mới: ${record.totalScore} điểm). Bạn muốn giữ bản nào?`;
  const box = document.getElementById('dup-prompt');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function finishCameraGrade(record) {
  if (document.querySelector('input[name="after-scan"]:checked')?.value === 'view') showCameraResult();
}

function showCameraResult() {
  cameraPaused = true;
  document.getElementById('btn-resume-scan').classList.remove('hidden');
  document.getElementById('graded-viewer-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function scrollToCameraStage() {
  const stage = document.querySelector('#scan-mode-camera .camera-stage');
  const snapBtn = document.getElementById('btn-manual-snap');
  if (!stage) {
    document.getElementById('scan-mode-camera')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const bottomPad = window.innerWidth < 1024 ? 88 : 24;
  const topPad = 68;
  const stageRect = stage.getBoundingClientRect();
  const snapRect = snapBtn ? snapBtn.getBoundingClientRect() : stageRect;
  const targetForStage = window.scrollY + stageRect.top - topPad;
  const targetForSnap = window.scrollY + snapRect.bottom - (window.innerHeight - bottomPad);
  const fitsBoth = (snapRect.bottom - stageRect.top) <= (window.innerHeight - topPad - bottomPad);
  const finalY = Math.max(0, fitsBoth ? targetForStage : targetForSnap);
  window.scrollTo({ top: finalY, behavior: 'smooth' });
}

function resumeCameraScan() {
  resetCameraIdleTimer();
  cameraPaused = false;
  stableStartTime = null;
  document.getElementById('btn-resume-scan')?.classList.add('hidden');
  const video = document.getElementById('camera-video');
  if (video && video.paused && cameraStream) video.play().catch(() => {});
  if (cameraStream && !cameraLoopRaf) runCameraDetectionLoop();
  scrollToCameraStage();
}

function resumeCameraAfterViewerClosed(deletedIds = []) {
  const lastBtn = document.getElementById('btn-last-result');
  if (lastBtn && (!deletedIds.length || deletedIds.includes(lastBtn.dataset.id))) {
    lastBtn.classList.add('hidden');
    delete lastBtn.dataset.id;
  }
  if (!cameraStream) return;
  cameraPaused = false;
  waitForSheetRemoval = false;
  sheetGoneSince = null;
  stableStartTime = null;
  lastStableCorners = null;
  autoCaptureCooldownUntil = performance.now() + 800;
  document.getElementById('btn-resume-scan')?.classList.add('hidden');
  resetCameraIdleTimer();
  const video = document.getElementById('camera-video');
  if (video && video.paused) video.play().catch(() => {});
  if (!cameraLoopRaf) runCameraDetectionLoop();
  scrollToCameraStage();
}

function renderReviewQueue() {
  updateScanCount();
  const exam = getActiveExam();
  const card = document.getElementById('review-queue-card');
  const countEl = document.getElementById('review-queue-count');
  const listEl = document.getElementById('review-queue-list');
  if (!exam || !card) return;

  const needReview = (exam.results || []).filter((r) => r.needsReview);
  if (needReview.length === 0) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  countEl.textContent = needReview.length;
  listEl.innerHTML = needReview
    .map(
      (r) => `<button type="button" data-open-result="${escapeHtml(r.id)}" class="shrink-0 text-left px-3 py-2 rounded-xl border ${r.id === activeResultId ? 'bg-rose-600 text-white border-rose-700 shadow-sm' : 'bg-white text-rose-900 border-rose-200 hover:bg-rose-100'} transition"><div class="text-xs font-mono font-bold">SBD: ${escapeHtml(r.sbd || '???')} • Đề ${escapeHtml(r.examCode || '???')}</div><div class="text-[11px] opacity-90 truncate max-w-[190px]">${escapeHtml(r.smartWarnings?.[0] || 'Cần kiểm tra')}</div></button>`
    )
    .join('');
}

function renderViewerQuickStudentPicker(exam, record) {
  const wrap = document.getElementById('viewer-quick-student-wrap');
  const sel = document.getElementById('viewer-quick-student');
  const countEl = document.getElementById('viewer-quick-student-count');
  if (!wrap || !sel) return;
  const roster = exam?.roster || [];
  if (!roster.length) {
    wrap.classList.add('hidden');
    return;
  }
  const targetCls = String(record.className || exam.activeClass || '').trim();
  const targetKey = normClassKey(targetCls);
  const pool = targetKey
    ? roster.filter((st) => normClassKey(st.className) === targetKey)
    : roster;
  if (!pool.length) {
    wrap.classList.add('hidden');
    return;
  }
  const gradedKeys = new Set();
  for (const r of (exam.results || [])) {
    if (r.id === record.id || !r.sbd) continue;
    gradedKeys.add(`${normClassKey(r.className)}|${normSbd(r.sbd)}`);
  }
  const ungraded = pool.filter((st) => !gradedKeys.has(`${normClassKey(st.className)}|${normSbd(st.sbd)}`));
  wrap.classList.remove('hidden');
  if (countEl) {
    countEl.textContent = targetCls
      ? `Lớp ${targetCls}: còn ${ungraded.length}/${pool.length}`
      : `Còn ${ungraded.length}/${pool.length}`;
  }
  if (!ungraded.length) {
    sel.innerHTML = '<option value="">✓ Đã chấm đủ danh sách lớp này</option>';
    return;
  }
  const opts = ['<option value="">— Chạm để gán nhanh SBD &amp; Họ tên —</option>'];
  ungraded.forEach((st, idx) => {
    const clsTag = (!targetCls && st.className) ? ` (${st.className})` : '';
    const val = JSON.stringify({ sbd: st.sbd || '', name: st.name || '', className: st.className || '' });
    opts.push(`<option value="${escapeHtml(val)}">${escapeHtml(st.sbd)} — ${escapeHtml(st.name)}${escapeHtml(clsTag)}</option>`);
  });
  sel.innerHTML = opts.join('');
}

function getEffectiveViewerNavIds(exam) {
  const existing = new Set((exam?.results || []).map((r) => r.id));
  let ids = viewerNavIds.filter((id) => existing.has(id));
  if (activeResultId && !ids.includes(activeResultId)) {
    const shownValid = shownResultIds.filter((id) => existing.has(id));
    if (shownValid.includes(activeResultId)) {
      ids = shownValid;
    } else {
      ids = (exam?.results || []).map((r) => r.id);
    }
    viewerNavIds = [...ids];
  }
  return ids;
}

function updateViewerNavBar(exam) {
  const prevBtn = document.getElementById('btn-viewer-prev');
  const nextBtn = document.getElementById('btn-viewer-next');
  const posEl = document.getElementById('viewer-nav-pos');
  const badgeEl = document.getElementById('viewer-review-mode-badge');
  const ids = getEffectiveViewerNavIds(exam);
  const idx = activeResultId ? ids.indexOf(activeResultId) : -1;
  if (posEl) {
    posEl.textContent = ids.length > 0 && idx >= 0 ? `${idx + 1}/${ids.length}` : '1/1';
  }
  if (prevBtn) prevBtn.disabled = idx <= 0;
  if (nextBtn) nextBtn.disabled = idx < 0 || idx >= ids.length - 1;
  if (badgeEl) badgeEl.classList.toggle('hidden', !viewerReviewMode);
}

function flushPendingViewerEdits() {
  const exam = getActiveExam();
  if (!exam || !activeResultId) return false;
  const card = document.getElementById('graded-viewer-card');
  if (!card || card.classList.contains('hidden')) return false;
  const record = (exam.results || []).find((r) => r.id === activeResultId);
  if (!record) return false;

  const sbdEl = document.getElementById('viewer-edit-sbd');
  const codeEl = document.getElementById('viewer-edit-code');
  const clsEl = document.getElementById('viewer-edit-class');
  const nameEl = document.getElementById('viewer-edit-name');
  const essayEl = document.getElementById('viewer-edit-essay');

  const prevSbd = String(record.sbd || '').trim();
  const prevCode = String(record.examCode || '').trim();
  const prevCls = String(record.className || '').trim();
  const autoBlankNames = ['Chưa rõ tên', 'Ngoài danh sách', 'Ngoài danh sách lớp'];
  const prevDisplayedName = record.manualStudentName || (!autoBlankNames.includes(record.studentName) ? (record.studentName || '') : '');
  const prevEssay = record.essayScore != null ? String(record.essayScore) : '';

  const nextSbd = (sbdEl?.value || '').trim();
  const nextCode = (codeEl?.value || '').trim();
  const nextCls = (clsEl?.value || '').trim();
  const nextName = (nameEl?.value || '').trim();
  const rawEssayStr = (essayEl?.value || '').trim().replace(',', '.');

  let nextEssayVal = record.essayScore ?? null;
  let essayChanged = false;
  if (rawEssayStr === '') {
    if (prevEssay !== '') {
      nextEssayVal = null;
      essayChanged = true;
    }
  } else {
    const parsed = Number(rawEssayStr);
    if (Number.isFinite(parsed) && parsed >= 0) {
      const rounded = Math.round(parsed * 100) / 100;
      if (rounded !== record.essayScore) {
        nextEssayVal = rounded;
        essayChanged = true;
      }
    }
  }

  const sbdChanged = nextSbd !== prevSbd;
  const codeChanged = nextCode !== prevCode;
  const clsChanged = nextCls !== prevCls;
  const nameChanged = nextName !== prevDisplayedName;

  if (!sbdChanged && !codeChanged && !clsChanged && !nameChanged && !essayChanged) {
    return false;
  }

  record.sbd = nextSbd;
  record.examCode = nextCode;
  record.className = nextCls;
  if (nextCls) {
    exam.classes = exam.classes || [];
    if (!exam.classes.some((c) => normClassKey(c) === normClassKey(nextCls))) {
      exam.classes.push(nextCls);
    }
  }
  if (sbdChanged || clsChanged) {
    delete record.manualStudentName;
    if (Array.isArray(record.confirmedWarnings)) {
      record.confirmedWarnings = record.confirmedWarnings.filter((w) => !w.startsWith('Trùng số báo danh:'));
    }
  } else if (nameChanged) {
    const autoInfo = findStudentInfo(exam, record.sbd, record.className);
    if (nextName && nextName !== autoInfo.name && !autoBlankNames.includes(nextName)) {
      record.manualStudentName = nextName;
    } else {
      delete record.manualStudentName;
    }
  }
  if (essayChanged) {
    record.essayScore = nextEssayVal;
  }

  refreshAllDuplicateWarnings(exam);
  saveState();
  renderGradeClassBar(exam);
  renderScoresDashboard();
  return true;
}

async function openResultFromScores(resultId, { reviewMode = false, navIds = null } = {}) {
  viewerSavedScrollY = window.scrollY || document.documentElement.scrollTop || 0;
  viewerOpenedFromScores = true;
  viewerReviewMode = Boolean(reviewMode);
  viewerNavIds = Array.isArray(navIds) ? [...navIds] : [...shownResultIds];
  switchMainTab('scan');
  await openResultInViewer(resultId);
  const card = document.getElementById('graded-viewer-card');
  if (card) {
    const headerH = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header-height'), 10) || 64;
    const top = Math.max(0, card.getBoundingClientRect().top + window.scrollY - headerH - 8);
    window.scrollTo({ top, left: 0, behavior: 'instant' });
  }
}

async function navigateViewer(delta) {
  if (isSwitchingViewer || !delta) return;
  const exam = getActiveExam();
  if (!exam || !activeResultId) return;
  isSwitchingViewer = true;
  try {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id && activeEl.id.startsWith('viewer-edit-')) {
      activeEl.blur();
    }
    flushPendingViewerEdits();
    const ids = getEffectiveViewerNavIds(exam);
    const idx = ids.indexOf(activeResultId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    await openResultInViewer(ids[nextIdx]);
  } finally {
    isSwitchingViewer = false;
  }
}

function closeResultViewer() {
  if (isSwitchingViewer) return;
  isSwitchingViewer = true;
  try {
    const activeEl = document.activeElement;
    if (activeEl && activeEl.id && activeEl.id.startsWith('viewer-edit-')) {
      activeEl.blur();
    }
    flushPendingViewerEdits();
    document.getElementById('graded-viewer-card')?.classList.add('hidden');
    activeResultId = null;
    viewerReviewMode = false;
    stopVietnameseSpeech();
    if (viewerOpenedFromScores) {
      const targetY = viewerSavedScrollY;
      viewerOpenedFromScores = false;
      switchMainTab('scores');
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, left: 0, behavior: 'instant' });
      });
    }
  } finally {
    isSwitchingViewer = false;
  }
}

async function openResultInViewer(resultId) {
  const exam = getActiveExam();
  if (!exam) return;
  const record = (exam.results || []).find((r) => r.id === resultId);
  if (!record) return;

  activeResultId = resultId;
  document.getElementById('graded-viewer-card').classList.remove('hidden');
  updateViewerNavBar(exam);

  const warnEl = document.getElementById('viewer-warnings');
  if (record.smartWarnings?.length) {
    warnEl.classList.remove('hidden');
    warnEl.innerHTML = record.smartWarnings.map((w) => `<div class="font-semibold">• ${escapeHtml(w)}</div>`).join('');
    // Sai mã đề làm điểm không đúng nên không cho bỏ qua, phải sửa mã
    const canConfirm = record.smartWarnings.filter((w) => !w.startsWith('Sai mã đề'));
    if (canConfirm.length) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '✓ Xác nhận bài không lỗi';
      btn.className = 'w-full min-h-[2.75rem] rounded-lg bg-brand-700 text-white text-sm font-bold';
      btn.addEventListener('click', async () => {
        flushPendingViewerEdits();
        record.confirmedWarnings = [...(record.confirmedWarnings || []), ...canConfirm];
        recomputeRecord(exam, record);
        saveState();
        refreshAfterResultsChange(exam);
        document.getElementById('btn-last-result')?.classList.add('hidden');
        if (viewerReviewMode && !isRecordNeedsReview(record)) {
          const curIdx = viewerNavIds.indexOf(record.id);
          const byId = new Map((exam.results || []).map((r) => [r.id, r]));
          viewerNavIds = viewerNavIds.filter((id) => id !== record.id && isRecordNeedsReview(byId.get(id)));
          if (viewerNavIds.length > 0) {
            const nextId = viewerNavIds[Math.min(Math.max(curIdx, 0), viewerNavIds.length - 1)];
            await openResultInViewer(nextId);
            showToast(`Đã xác nhận — sang bài lỗi kế tiếp (còn ${viewerNavIds.length} bài).`);
            return;
          }
          showToast('Đã duyệt xong toàn bộ bài cần kiểm tra!');
          closeResultViewer();
          return;
        }
        await openResultInViewer(record.id);
        showToast('Đã xác nhận bài, không còn cảnh báo.');
      });
      warnEl.appendChild(btn);
    }
  } else {
    warnEl.classList.add('hidden');
  }

  document.getElementById('viewer-student-name').textContent = `${record.studentName || '—'}${record.className ? ` (${record.className})` : ''}`;
  document.getElementById('viewer-total-score').textContent = record.totalScore;
  document.getElementById('viewer-max-score').textContent = `/ ${record.maxScore}`;
  document.getElementById('viewer-edit-sbd').value = record.sbd || '';
  document.getElementById('viewer-edit-code').value = record.examCode || '';
  const editClsEl = document.getElementById('viewer-edit-class');
  if (editClsEl) editClsEl.value = record.className || '';
  const editNameEl = document.getElementById('viewer-edit-name');
  if (editNameEl) {
    const autoBlankNames = ['Chưa rõ tên', 'Ngoài danh sách', 'Ngoài danh sách lớp'];
    editNameEl.value = record.manualStudentName || (!autoBlankNames.includes(record.studentName) ? (record.studentName || '') : '');
  }
  updateViewerNameDatalist(exam, record.className || '');
  renderViewerQuickStudentPicker(exam, record);
  const editEssayEl = document.getElementById('viewer-edit-essay');
  if (editEssayEl) editEssayEl.value = record.essayScore != null ? String(record.essayScore) : '';

  const essayRowHtml = record.essayScore != null
    ? `<div class="flex flex-wrap justify-between gap-2 text-brand-800"><span>Tự luận (cộng thêm):</span><strong>+${escapeHtml(record.essayScore)} đ</strong></div>`
    : '';
  document.getElementById('viewer-section-breakdown').innerHTML = `
    <div class="flex flex-wrap justify-between gap-2"><span>Phần I (ABCD):</span><strong>${escapeHtml(record.part1.score)} đ (${escapeHtml(record.part1.correctCount)}/${escapeHtml(record.part1.activeCount)} câu)</strong></div>
    <div class="flex flex-wrap justify-between gap-2"><span>Phần II (Đúng/Sai):</span><strong>${escapeHtml(record.part2.score)} đ (${escapeHtml((record.part2.details || []).reduce((n, d) => n + d.matchedSubCount, 0))}/${escapeHtml(record.part2.activeCount * 4)} ý • ${escapeHtml(record.part2.correctCount)}/${escapeHtml(record.part2.activeCount)} câu trọn)</strong></div>
    <div class="flex flex-wrap justify-between gap-2"><span>Phần III (Trả lời ngắn):</span><strong>${escapeHtml(record.part3.score)} đ (${escapeHtml(record.part3.correctCount)}/${escapeHtml(record.part3.activeCount)} câu)</strong></div>
    ${essayRowHtml}
  `;
  document.getElementById('viewer-meta-info').textContent = `${record.sourceLabel || 'Phiếu'} • Xoay tự động: ${record.rotatedDegrees || 0}°`;

  const canvas = document.getElementById('result-overlay-canvas');
  const tpl = getTemplate(exam.templateId);
  const dataUrl = await getSheetImage(record.id);
  const imgEl = dataUrl ? await loadImageElementFromDataUrl(dataUrl) : null;

  drawGradedOverlay(canvas, imgEl, tpl, record, record, {
    showDebugGrid: debugGridEnabled,
    calibrationOverride: debugGridEnabled ? draftCalibration : null
  });

  renderReviewQueue();
}

async function handleCanvasManualEdit(event) {
  const exam = getActiveExam();
  if (!exam || !activeResultId) return;
  const record = (exam.results || []).find((r) => r.id === activeResultId);
  if (!record) return;

  const canvas = event.currentTarget;
  const rect = canvas.getBoundingClientRect();
  const xNorm = (event.clientX - rect.left) / rect.width;
  const yNorm = (event.clientY - rect.top) / rect.height;

  const tpl = getTemplate(exam.templateId);
  const hit = hitTestBubble(xNorm, yNorm, tpl, debugGridEnabled ? draftCalibration : null);
  if (!hit) return;

  record.questionStatuses = record.questionStatuses || { part1: {}, part2: {}, part3: {} };
  record.questionStatuses.part1 = record.questionStatuses.part1 || {};
  record.questionStatuses.part2 = record.questionStatuses.part2 || {};
  record.questionStatuses.part3 = record.questionStatuses.part3 || {};

  if (hit.section === 'part1') {
    const curr = record.answers.part1[hit.question] || '';
    record.answers.part1[hit.question] = curr === hit.value ? '' : hit.value;
    if (record.doubleFlags?.part1) delete record.doubleFlags.part1[hit.question];
    record.questionStatuses.part1[hit.question] = record.answers.part1[hit.question] ? 'marked' : 'blank';
    showToast(`Sửa P.I - Câu ${hit.question} → ${record.answers.part1[hit.question] || '(Trống)'}`);
  } else if (hit.section === 'part2') {
    record.answers.part2[hit.question] = record.answers.part2[hit.question] || {};
    const curr = record.answers.part2[hit.question][hit.subItem] || '';
    record.answers.part2[hit.question][hit.subItem] = curr === hit.value ? '' : hit.value;
    if (record.doubleFlags?.part2) delete record.doubleFlags.part2[`${hit.question}_${hit.subItem}`];
    record.questionStatuses.part2[hit.question] = record.questionStatuses.part2[hit.question] || {};
    record.questionStatuses.part2[hit.question][hit.subItem] = record.answers.part2[hit.question][hit.subItem] ? 'marked' : 'blank';
    showToast(`Sửa P.II - Câu ${hit.question}${hit.subItem} → ${record.answers.part2[hit.question][hit.subItem] || '(Trống)'}`);
  } else if (hit.section === 'part3') {
    record.part3Cols = record.part3Cols || {};
    const colsPerP3 = tpl.sections?.part3?.colsPerQuestion || 4;
    const cols = Array.isArray(record.part3Cols[hit.question])
      ? [...record.part3Cols[hit.question]]
      : Array.from({ length: colsPerP3 }, (_, idx) => String(record.answers.part3[hit.question] || '')[idx] || '');
    cols[hit.subItem] = cols[hit.subItem] === hit.value ? '' : hit.value;
    record.part3Cols[hit.question] = cols;
    record.answers.part3[hit.question] = cols.join('');
    const stillHasDouble = cols.includes('?');
    if (!stillHasDouble && record.doubleFlags?.part3) delete record.doubleFlags.part3[hit.question];
    record.questionStatuses.part3[hit.question] = stillHasDouble ? 'double' : record.answers.part3[hit.question] ? 'marked' : 'blank';
    showToast(`Sửa P.III - Câu ${hit.question} → "${record.answers.part3[hit.question] || '(Trống)'}"`);
  }

  refreshAllDuplicateWarnings(exam);
  saveState();
  renderScoresDashboard();
  await openResultInViewer(record.id);
}

// ============================================================================
// 6. TAB 3: TEMPLATE BUILDER
// ============================================================================

function initTemplateBuilderOnce() {
  if (templateBuilder) return;
  const canvas = document.getElementById('builder-canvas');
  if (!canvas) return;
  templateBuilder = new TemplateBuilderController(canvas, renderBuilderInspector);
  attachBuilderTools(templateBuilder);
}

function renderBuilderInspector() {
  const box = document.getElementById('builder-inspector');
  if (!box || !templateBuilder) return;
  const reg = templateBuilder.getSelectedRegion();
  if (!reg) {
    box.innerHTML = `<div class="text-xs text-slate-500">Tổng số vùng: <strong>${templateBuilder.regions.length}</strong>. Bấm vào 1 khung vùng trên ảnh để chỉnh hàng/cột.</div>`;
    return;
  }

  const isTF = reg.type === 'true_false_cluster';
  const hasStartQ = ['part1', 'part2', 'part3'].includes(reg.section);

  const secDisplayNames = {
    sbd: 'Số báo danh',
    examCode: 'Mã đề',
    part1: 'Phần I (ABCD)',
    part2: 'Phần II (Đúng/Sai)',
    part3: 'Phần III (Trả lời ngắn)'
  };
  const bubbleCount = Array.isArray(reg.bubbles) ? reg.bubbles.length : null;
  const uncertainNote = reg.uncertain
    ? `<div class="rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-2 text-[11px] text-amber-900 leading-relaxed">⚠️ Vùng cần xác nhận: ${escapeHtml(reg.reason || 'Vui lòng kiểm tra lại loại vùng')}</div>`
    : '';

  box.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
      <span class="text-xs font-bold text-slate-800">${escapeHtml(secDisplayNames[reg.section] || reg.section)} ${bubbleCount !== null ? `(${escapeHtml(bubbleCount)} ô)` : `(${escapeHtml(reg.rows)}×${escapeHtml(reg.cols)})`}</span>
      <button id="btn-builder-del-reg" type="button" class="text-xs font-semibold text-rose-600 hover:underline shrink-0">Xóa vùng</button>
    </div>
    ${uncertainNote}
    <div class="text-xs">
      <label class="block text-[11px] text-slate-500 mb-1">Loại vùng</label>
      <select id="insp-section" class="w-full min-h-[2.25rem] px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold">
        <option value="sbd" ${reg.section === 'sbd' ? 'selected' : ''}>Số báo danh (SBD 0–9)</option>
        <option value="examCode" ${reg.section === 'examCode' ? 'selected' : ''}>Mã đề (0–9)</option>
        <option value="part1" ${reg.section === 'part1' ? 'selected' : ''}>Phần I (Trắc nghiệm ABCD)</option>
        <option value="part2" ${reg.section === 'part2' ? 'selected' : ''}>Phần II (Đúng / Sai a–d)</option>
        <option value="part3" ${reg.section === 'part3' ? 'selected' : ''}>Phần III (Trả lời ngắn -, , 0–9)</option>
      </select>
    </div>
    <div class="grid grid-cols-2 gap-2 text-xs">
      <div class="min-w-0">
        <label class="block text-[11px] text-slate-500 mb-1">Số hàng</label>
        <input id="insp-rows" type="number" min="1" max="50" value="${escapeHtml(reg.rows)}" class="w-full min-h-[2.25rem] px-2.5 py-1 rounded-lg border border-slate-300 font-semibold">
      </div>
      <div class="min-w-0">
        <label class="block text-[11px] text-slate-500 mb-1">${isTF ? 'Số câu trong cụm' : 'Số cột'}</label>
        <input id="insp-cols" type="number" min="1" max="12" value="${escapeHtml(isTF ? reg.questionCount : reg.cols)}" class="w-full min-h-[2.25rem] px-2.5 py-1 rounded-lg border border-slate-300 font-semibold">
      </div>
      ${
        hasStartQ
          ? `<div class="min-w-0">
              <label class="block text-[11px] text-slate-500 mb-1">Bắt đầu từ câu</label>
              <input id="insp-startq" type="number" min="1" max="100" value="${escapeHtml(reg.startQuestion)}" class="w-full min-h-[2.25rem] px-2.5 py-1 rounded-lg border border-slate-300 font-semibold">
            </div>`
          : ''
      }
      <div class="min-w-0">
        <label class="block text-[11px] text-slate-500 mb-1">Tọa độ (x, y, rộng×cao)</label>
        <div class="min-h-[2.25rem] px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[10px] flex items-center text-slate-600 break-all">
          ${escapeHtml(reg.x.toFixed(2))}, ${escapeHtml(reg.y.toFixed(2))} (${escapeHtml(reg.w.toFixed(2))}×${escapeHtml(reg.h.toFixed(2))})
        </div>
      </div>
    </div>
  `;

  document.getElementById('insp-section')?.addEventListener('change', (e) => {
    templateBuilder.updateSelectedRegion({ section: e.target.value });
  });
  document.getElementById('insp-rows')?.addEventListener('input', (e) => {
    templateBuilder.updateSelectedRegion({ rows: Math.max(1, parseInt(e.target.value || '1', 10)) });
  });
  document.getElementById('insp-cols')?.addEventListener('input', (e) => {
    const val = Math.max(1, parseInt(e.target.value || '1', 10));
    templateBuilder.updateSelectedRegion(isTF ? { questionCount: val } : { cols: val });
  });
  const startQEl = document.getElementById('insp-startq');
  if (startQEl) {
    startQEl.addEventListener('input', (e) => {
      templateBuilder.updateSelectedRegion({ startQuestion: Math.max(1, parseInt(e.target.value || '1', 10)) });
    });
  }
  document.getElementById('btn-builder-del-reg')?.addEventListener('click', () => templateBuilder.deleteSelectedRegion());
}

function renderTemplatePreview() {
  const select = document.getElementById('preview-template-select');
  const exam = getActiveExam();
  if (!select.value && exam) select.value = exam.templateId;

  const tpl = getTemplate(select.value || 'thpt_2025_3_phan');
  const delBtn = document.getElementById('btn-delete-custom-tpl');
  if (delBtn) delBtn.classList.toggle('hidden', !tpl.isCustom);

  const layout = generateBubbleCoordinates(tpl);
  const svg = document.getElementById('template-preview-svg');
  const W = 707;
  const H = 1000;
  const sectionColors = { sbd: '#0284c7', examCode: '#7c3aed', part1: '#0f766e', part2: '#d97706', part3: '#e11d48' };

  let shapes = `<rect x="24" y="24" width="${W - 48}" height="${H - 48}" fill="none" stroke="#e2e8f0" stroke-dasharray="6 4"/>`;
  layout.fiducials.forEach((f) => {
    const cx = 30 + f.x * (W - 60);
    const cy = 30 + f.y * (H - 60);
    shapes += `<rect x="${cx - 10}" y="${cy - 10}" width="20" height="20" fill="#0f172a"/>`;
  });
  layout.bubbles.forEach((b) => {
    const cx = 30 + b.x * (W - 60);
    const cy = 30 + b.y * (H - 60);
    const r = Math.max(3.5, b.r * (W - 60));
    shapes += `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="none" stroke="${sectionColors[b.section] || '#334155'}" stroke-width="1.35"/>`;
  });
  svg.innerHTML = shapes;

  const countsHtml = Object.entries(layout.bySection)
    .map(([sec, list]) => `<div class="flex items-center justify-between py-2 border-b border-slate-100"><span class="flex items-center gap-2 text-slate-700"><span class="w-3 h-3 rounded-full inline-block" style="background:${sectionColors[sec] || '#334155'}"></span>${escapeHtml(tpl.sections[sec]?.label || sec)}</span><span class="font-mono font-semibold text-slate-900">${list.length} ô</span></div>`)
    .join('');

  document.getElementById('template-preview-meta').innerHTML = `
    <div class="rounded-xl border border-slate-200 p-4 bg-slate-50/70 space-y-2">
      <div class="font-bold text-slate-900">${escapeHtml(tpl.name)}</div>
      <p class="text-xs text-slate-500">${escapeHtml(tpl.description || '')}</p>
      <div class="text-xs text-slate-600 pt-1">Khổ giấy: <strong>${escapeHtml(tpl.paperSize || 'A4')}</strong> • Tổng ô tô: <strong>${layout.bubbles.length}</strong></div>
    </div>
    <div class="rounded-xl border border-slate-200 p-4 bg-white">
      <div class="text-xs font-bold uppercase text-slate-500 mb-2">Phân bổ tọa độ chuẩn hóa (0.0 – 1.0)</div>
      ${countsHtml}
    </div>
  `;
}

// ============================================================================
// 7. TAB 4: BẢNG ĐIỂM, BIỂU ĐỒ CANVAS, XUẤT CSV & GÓI ẢNH TRẢ BÀI .ZIP
// ============================================================================

function drawScoreDistributionChart(results, maxScore) {
  const canvas = document.getElementById('score-distribution-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);

  const safeMax = Math.max(1, Number(maxScore) || 10);
  const binCount = 10;
  const bins = new Array(binCount).fill(0);

  results.forEach((r) => {
    const ratio = Math.max(0, Math.min(0.9999, (Number(r.totalScore) || 0) / safeMax));
    bins[Math.floor(ratio * binCount)]++;
  });

  const maxFreq = Math.max(1, ...bins);
  const padL = 36;
  const padR = 16;
  const padT = 26;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const stepW = plotW / binCount;
  const barW = stepW * 0.66;

  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(W - padR, y);
    ctx.stroke();
  }

  for (let i = 0; i < binCount; i++) {
    const count = bins[i];
    const barH = (count / maxFreq) * plotH;
    const x = padL + i * stepW + (stepW - barW) / 2;
    const y = padT + plotH - barH;

    ctx.fillStyle = i < 5 ? '#f59e0b' : '#0f766e';
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y, barW, barH, [6, 6, 0, 0]) : ctx.fillRect(x, y, barW, barH);
    ctx.fill();

    if (count > 0) {
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(count), x + barW / 2, y - 6);
    }

    const low = ((safeMax * i) / binCount).toFixed(safeMax === 10 ? 0 : 1);
    const high = ((safeMax * (i + 1)) / binCount).toFixed(safeMax === 10 ? 0 : 1);
    ctx.fillStyle = '#64748b';
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${low}-${high}`, x + barW / 2, H - 12);
  }
}

function renderQuestionErrorAnalysis(results) {
  const listEl = document.getElementById('question-error-list');
  if (!listEl) return;

  const validResults = results.filter((r) => r.status === 'OK');
  if (validResults.length === 0) {
    listEl.innerHTML = '<div class="text-slate-400 py-4 text-center">Chưa có bài hợp lệ để phân tích câu hỏi.</div>';
    return;
  }

  const statsMap = new Map();
  const track = (key, label, isWrong) => {
    const cur = statsMap.get(key) || { label, wrong: 0, total: 0 };
    cur.total++;
    if (isWrong) cur.wrong++;
    statsMap.set(key, cur);
  };

  for (const r of validResults) {
    (r.part1?.details || []).forEach((d) => track(`P1_${d.question}`, `Phần I - Câu ${d.question}`, !d.isCorrect));
    (r.part2?.details || []).forEach((d) => track(`P2_${d.question}`, `Phần II - Câu ${d.question}`, d.matchedSubCount < 4));
    (r.part3?.details || []).forEach((d) => track(`P3_${d.question}`, `Phần III - Câu ${d.question}`, !d.isCorrect));
  }

  const rows = Array.from(statsMap.values())
    .map((s) => ({ ...s, wrongRate: (s.wrong / Math.max(1, s.total)) * 100 }))
    .sort((a, b) => b.wrongRate - a.wrongRate);

  listEl.innerHTML = rows
    .map((item) => {
      const isCritical = item.wrongRate > 80;
      return `<div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border ${isCritical ? 'bg-rose-100 border-rose-300 text-rose-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'}"><span>${escapeHtml(item.label)} ${isCritical ? '⚠️' : ''}</span><span class="font-mono shrink-0">${item.wrong}/${item.total} sai (${item.wrongRate.toFixed(0)}%)</span></div>`;
    })
    .join('');
}

const selectedResultIds = new Set();
let shownResultIds = [];
let lastDeleted = null;

function updateBulkBar() {
  const exam = getActiveExam();
  const results = exam?.results || [];
  const canUndo = Boolean(lastDeleted && lastDeleted.examId === exam?.id);
  const ids = new Set(results.map((r) => r.id));
  [...selectedResultIds].forEach((id) => { if (!ids.has(id)) selectedResultIds.delete(id); });
  const n = selectedResultIds.size;
  document.getElementById('scores-bulk-bar').classList.toggle('hidden', !results.length && !canUndo);
  const btn = document.getElementById('btn-delete-selected');
  btn.disabled = n === 0;
  btn.textContent = n ? `Xóa đã chọn (${n})` : 'Xóa đã chọn';
  document.getElementById('scores-select-all').checked =
    shownResultIds.length > 0 && shownResultIds.every((id) => selectedResultIds.has(id));
  const undo = document.getElementById('btn-undo-delete');
  undo.classList.toggle('hidden', !canUndo);
  if (canUndo) undo.textContent = `Hoàn tác (${lastDeleted.items.length})`;
}

/** Ảnh của lần xóa trước chỉ bị dọn khi có lần xóa mới, để còn hoàn tác được. */
function purgeLastDeletedImages() {
  if (!lastDeleted) return;
  const used = new Set(state.exams.flatMap((e) => (e.results || []).map((r) => r.id)));
  lastDeleted.items.filter((it) => !used.has(it.record.id)).forEach((it) => deleteSheetImage(it.record.id));
  lastDeleted = null;
}

function refreshAfterResultsChange(exam) {
  refreshAllDuplicateWarnings(exam);
  saveState();
  renderReviewQueue();
  renderScoresDashboard();
}

function deleteResults(ids, question) {
  const exam = getActiveExam();
  if (!exam) return;
  const target = new Set(ids);
  const items = (exam.results || []).map((record, index) => ({ record, index })).filter((it) => target.has(it.record.id));
  if (!items.length) return showToast('Không có bài nào thuộc nhóm này.');
  if (question && !confirm(`${question} (${items.length} bài)`)) return;
  purgeLastDeletedImages();
  lastDeleted = { examId: exam.id, items };
  exam.results = exam.results.filter((r) => !target.has(r.id));
  if (target.has(activeResultId)) {
    activeResultId = null;
    document.getElementById('graded-viewer-card').classList.add('hidden');
    stopVietnameseSpeech();
    resumeCameraAfterViewerClosed([...target]);
  }
  refreshAfterResultsChange(exam);
  showToast(`Đã xóa ${items.length} bài. Bấm Hoàn tác nếu xóa nhầm.`);
}

function undoDeleteResults() {
  const exam = getActiveExam();
  if (!exam || lastDeleted?.examId !== exam.id) return;
  const list = [...(exam.results || [])];
  lastDeleted.items.forEach((it) => list.splice(it.index, 0, it.record));
  const count = lastDeleted.items.length;
  exam.results = list;
  lastDeleted = null;
  refreshAfterResultsChange(exam);
  showToast(`Đã khôi phục ${count} bài.`);
}

function quickDeleteResults(kind) {
  const results = getActiveExam()?.results || [];
  const seen = new Set();
  const groups = {
    dup: ['Xóa các bài quét trùng SBD (cùng lớp)?', (r) => {
      const sbd = String(r.sbd || '').trim();
      if (!sbd) return false;
      const key = JSON.stringify([normClassKey(r.className), sbd, r.examCode, r.answers]);
      const isDup = seen.has(key);
      seen.add(key);
      return isDup;
    }],
    bad: ['Xóa các bài đọc lỗi?', (r) => r.status === 'MISSING_EXAM_CODE' || !r.fiducialsFound],
    zero: ['Xóa các bài 0 điểm?', (r) => !Number(r.totalScore)],
    all: ['Xóa TOÀN BỘ bài chấm của kỳ thi này?', () => true]
  };
  if (!groups[kind]) return;
  const [question, match] = groups[kind];
  deleteResults(results.filter(match).map((r) => r.id), question);
}

function bindScoreDeleteEvents() {
  document.getElementById('scores-select-all')?.addEventListener('change', (e) => {
    shownResultIds.forEach((id) => (e.target.checked ? selectedResultIds.add(id) : selectedResultIds.delete(id)));
    renderScoresDashboard();
  });
  document.getElementById('btn-delete-selected')?.addEventListener('click', () => deleteResults([...selectedResultIds], 'Xóa các bài đã chọn?'));
  document.getElementById('scores-quick-delete')?.addEventListener('change', (e) => {
    const kind = e.target.value;
    e.target.value = '';
    quickDeleteResults(kind);
  });
  document.getElementById('btn-undo-delete')?.addEventListener('click', undoDeleteResults);
}

function renderScoresDashboard() {
  const exam = getActiveExam();
  const results = exam?.results || [];
  const emptyEl = document.getElementById('scores-empty-state');
  const wrapEl = document.getElementById('scores-table-wrap');
  const kpiGrid = document.getElementById('scores-kpi-grid');
  const analyticsGrid = document.getElementById('scores-analytics-grid');
  const tbody = document.getElementById('scores-table-body');

  const classBar = document.getElementById('scores-class-bar');
  const classSel = document.getElementById('scores-class-filter');
  const classHint = document.getElementById('scores-class-scope-hint');
  const compCard = document.getElementById('class-comparison-card');
  const compBody = document.getElementById('class-comparison-body');

  const cardListEl = document.getElementById('scores-card-list');
  const toolsBar = document.getElementById('scores-tools-bar');
  const reviewErrBtn = document.getElementById('btn-review-errors');
  const reviewErrCount = document.getElementById('review-errors-count');

  if (results.length === 0) {
    shownResultIds = [];
    updateBulkBar();
    emptyEl.classList.remove('hidden');
    wrapEl.classList.add('hidden');
    cardListEl?.classList.add('hidden');
    toolsBar?.classList.add('hidden');
    reviewErrBtn?.classList.add('hidden');
    kpiGrid.classList.add('hidden');
    analyticsGrid.classList.add('hidden');
    classBar?.classList.add('hidden');
    compCard?.classList.add('hidden');
    document.getElementById('scores-filter-bar')?.classList.add('hidden');
    return;
  }

  // Gom thống kê theo từng lớp để dựng bộ lọc và bảng so sánh
  const classBuckets = new Map();
  let unassignedCount = 0;
  results.forEach((r) => {
    const c = String(r.className || '').trim();
    if (!c) {
      unassignedCount++;
      return;
    }
    const k = normClassKey(c);
    if (!classBuckets.has(k)) classBuckets.set(k, { name: c, items: [] });
    classBuckets.get(k).items.push(r);
  });
  const sortedClasses = Array.from(classBuckets.values()).sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }));

  if (activeScoreClassFilter !== '__all__' && activeScoreClassFilter !== '__unassigned__') {
    if (!classBuckets.has(normClassKey(activeScoreClassFilter))) activeScoreClassFilter = '__all__';
  }
  if (activeScoreClassFilter === '__unassigned__' && unassignedCount === 0) {
    activeScoreClassFilter = '__all__';
  }

  if (classBar && classSel) {
    classBar.classList.remove('hidden');
    const opts = [`<option value="__all__">Tất cả các lớp (${results.length} bài)</option>`];
    sortedClasses.forEach((b) => opts.push(`<option value="${escapeHtml(b.name)}">Lớp ${escapeHtml(b.name)} (${b.items.length} bài)</option>`));
    if (unassignedCount > 0) opts.push(`<option value="__unassigned__">Chưa phân lớp (${unassignedCount} bài)</option>`);
    classSel.innerHTML = opts.join('');
    classSel.value = activeScoreClassFilter;
    if (classHint) {
      const lbl = getActiveScoreClassLabel();
      classHint.textContent = lbl
        ? `Đang thống kê & xuất riêng cho: ${activeScoreClassFilter === '__unassigned__' ? lbl : `Lớp ${lbl}`}`
        : 'Thống kê, báo cáo Zalo, Excel và gói ảnh .zip đang tính chung toàn kỳ thi.';
    }
  }

  const classResults = getClassFilteredResults(exam);

  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');
  kpiGrid.classList.remove('hidden');
  analyticsGrid.classList.remove('hidden');

  const tpl = getTemplate(exam.templateId);
  const maxScore = calculateMaxScore(exam.scoringConfig, tpl).total || 10;
  const scores = classResults.map((r) => Number(r.totalScore) || 0);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;

  document.getElementById('kpi-count').textContent = classResults.length;
  document.getElementById('kpi-avg').textContent = avg.toFixed(2);
  document.getElementById('kpi-minmax').textContent = scores.length ? `${Math.max(...scores)} / ${Math.min(...scores)}` : '0 / 0';
  document.getElementById('kpi-pass').textContent = scores.length
    ? `${Math.round((scores.filter((s) => s >= maxScore * 0.5).length / scores.length) * 100)}%`
    : '0%';

  drawScoreDistributionChart(classResults, maxScore);
  renderQuestionErrorAnalysis(classResults);

  // Bảng so sánh nhanh giữa các lớp khi đang xem "Tất cả các lớp" và có >= 2 nhóm lớp
  const allBuckets = [...sortedClasses];
  if (unassignedCount > 0) {
    allBuckets.push({ name: 'Chưa phân lớp', filterVal: '__unassigned__', items: results.filter((r) => !String(r.className || '').trim()) });
  }
  if (compCard && compBody && activeScoreClassFilter === '__all__' && allBuckets.length >= 2) {
    compCard.classList.remove('hidden');
    compBody.innerHTML = allBuckets.map((b) => {
      const sc = b.items.map((r) => Number(r.totalScore) || 0);
      const bAvg = (sc.reduce((a, x) => a + x, 0) / sc.length).toFixed(2);
      const passPct = Math.round((sc.filter((s) => s >= maxScore * 0.5).length / sc.length) * 100);
      const warnCnt = b.items.filter((r) => r.needsReview).length;
      const fVal = b.filterVal || b.name;
      return `<tr data-pick-class="${escapeHtml(fVal)}" class="cursor-pointer hover:bg-brand-50/60 transition">
        <td class="py-2 px-3 font-bold text-slate-800">${escapeHtml(b.filterVal ? b.name : `Lớp ${b.name}`)}</td>
        <td class="py-2 px-3 text-right font-mono">${b.items.length}</td>
        <td class="py-2 px-3 text-right font-bold text-brand-700">${bAvg}</td>
        <td class="py-2 px-3 text-right font-mono">${Math.max(...sc)} / ${Math.min(...sc)}</td>
        <td class="py-2 px-3 text-right font-semibold text-emerald-700">${passPct}%</td>
        <td class="py-2 px-3 text-right ${warnCnt ? 'font-bold text-rose-600' : 'text-slate-400'}">${warnCnt}</td>
      </tr>`;
    }).join('');
  } else {
    compCard?.classList.add('hidden');
  }

  const filterBar = document.getElementById('scores-filter-bar');
  const filterCountEl = document.getElementById('scores-filter-count');
  if (filterBar) filterBar.classList.remove('hidden');
  if (toolsBar) toolsBar.classList.remove('hidden');
  if (cardListEl) cardListEl.classList.remove('hidden');

  const errorCountInClass = classResults.filter(isRecordNeedsReview).length;
  if (reviewErrBtn) {
    reviewErrBtn.classList.toggle('hidden', errorCountInClass === 0);
  }
  if (reviewErrCount) {
    reviewErrCount.textContent = String(errorCountInClass);
  }

  const queryNorm = normalizeSearchText(activeScoreSearch);
  const querySbdNorm = normSbd(activeScoreSearch);

  const filteredRaw = classResults.filter((r) => {
    const sc = Number(r.totalScore) || 0;
    if (activeScoreFilter === 'below5' && !(sc < 5)) return false;
    if (activeScoreFilter === 'good8' && !(sc >= 8)) return false;
    if (activeScoreFilter === 'error' && !isRecordNeedsReview(r)) return false;
    if (queryNorm) {
      const nameHit = normalizeSearchText(r.studentName).includes(queryNorm);
      const sbdRaw = String(r.sbd || '').toLowerCase();
      const sbdHit = sbdRaw.includes(queryNorm) || (querySbdNorm && normSbd(r.sbd).toLowerCase().includes(querySbdNorm.toLowerCase()));
      const clsHit = normalizeSearchText(r.className).includes(queryNorm);
      if (!nameHit && !sbdHit && !clsHit) return false;
    }
    return true;
  });

  const filtered = sortScoreRecords(filteredRaw, activeScoreSort);

  document.querySelectorAll('.score-filter-btn').forEach((btn) => {
    const isAct = btn.dataset.scoreFilter === activeScoreFilter;
    btn.classList.toggle('bg-brand-700', isAct);
    btn.classList.toggle('text-white', isAct);
    btn.classList.toggle('font-bold', isAct);
    btn.classList.toggle('bg-slate-100', !isAct);
    btn.classList.toggle('text-slate-700', !isAct);
  });

  shownResultIds = filtered.map((r) => r.id);
  // Chỉ giữ lựa chọn trên các bài đang hiển thị, tránh xóa nhầm bài bị bộ lọc ẩn
  [...selectedResultIds].forEach((id) => { if (!shownResultIds.includes(id)) selectedResultIds.delete(id); });
  updateBulkBar();

  if (filterCountEl) {
    filterCountEl.textContent = `Hiển thị ${filtered.length}/${classResults.length} bài`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="11" class="py-6 text-center text-xs text-slate-400">Không có bài nào khớp bộ lọc đang chọn.</td></tr>';
    if (cardListEl) {
      cardListEl.innerHTML = '<div class="rounded-xl bg-slate-50 border border-slate-200 py-6 px-4 text-center text-xs text-slate-400">Không có bài nào khớp bộ lọc đang chọn.</div>';
    }
    return;
  }

  tbody.innerHTML = filtered
    .map(
      (r) => `
      <tr data-open-result="${escapeHtml(r.id)}" class="cursor-pointer hover:bg-slate-50">
        <td data-row-actions class="sticky-table-col bg-white py-2 px-2.5 whitespace-nowrap">
          <input type="checkbox" data-select-result="${escapeHtml(r.id)}" ${selectedResultIds.has(r.id) ? 'checked' : ''} aria-label="Chọn bài" class="w-5 h-5 align-middle">
          <button type="button" data-delete-result="${escapeHtml(r.id)}" aria-label="Xóa bài" class="ml-2 w-9 h-9 rounded-lg bg-rose-50 text-rose-700 font-bold align-middle">✕</button>
        </td>
        <td class="py-2.5 px-3 font-mono font-semibold">${escapeHtml(r.sbd)}</td>
        <td class="py-2.5 px-3 font-medium text-slate-900">${escapeHtml(r.studentName || '—')}</td>
        <td class="py-2.5 px-3 text-slate-500">${escapeHtml(r.className || '')}</td>
        <td class="py-2.5 px-3 font-mono">${escapeHtml(r.examCode)}</td>
        <td class="py-2.5 px-3 text-right">${escapeHtml(r.part1.score)}</td>
        <td class="py-2.5 px-3 text-right">${escapeHtml(r.part2.score)}</td>
        <td class="py-2.5 px-3 text-right">${escapeHtml(r.part3.score)}</td>
        <td class="py-2.5 px-3 text-right text-slate-600">${r.essayScore != null ? escapeHtml(r.essayScore) : '—'}</td>
        <td class="py-2.5 px-3 text-right font-bold text-brand-700">${escapeHtml(r.totalScore)}</td>
        <td class="py-2.5 px-3 text-center">
          ${isRecordNeedsReview(r) ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-100 text-rose-700">Cần kiểm tra</span>' : '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-700">Hợp lệ</span>'}
        </td>
      </tr>`
    )
    .join('');

  if (cardListEl) {
    cardListEl.innerHTML = filtered
      .map((r) => {
        const isErr = isRecordNeedsReview(r);
        const essayChip = r.essayScore != null ? `<span>TL: <strong>${escapeHtml(r.essayScore)}</strong></span>` : '';
        return `
        <article data-open-result="${escapeHtml(r.id)}" class="score-card${isErr ? ' is-error' : ''}">
          <div class="score-card-top">
            <div class="score-card-meta">
              <span data-row-actions class="inline-flex items-center">
                <input type="checkbox" data-select-result="${escapeHtml(r.id)}" ${selectedResultIds.has(r.id) ? 'checked' : ''} aria-label="Chọn bài" class="w-4 h-4 accent-teal-700">
              </span>
              <span class="score-card-sbd">SBD ${escapeHtml(r.sbd || '—')}</span>
              ${r.className ? `<span class="score-card-cls">${escapeHtml(r.className)}</span>` : ''}
              ${r.examCode ? `<span class="score-card-cls">Đề ${escapeHtml(r.examCode)}</span>` : ''}
              ${isErr ? '<span class="score-card-badge-err">Cần kiểm tra</span>' : ''}
            </div>
            <button type="button" data-row-actions data-delete-result="${escapeHtml(r.id)}" aria-label="Xóa bài" class="score-card-del">✕</button>
          </div>
          <div class="score-card-main">
            <div class="score-card-name">${escapeHtml(r.studentName || '—')}</div>
            <div class="score-card-total">${escapeHtml(r.totalScore)}</div>
          </div>
          <div class="score-card-parts">
            <span>P.I: <strong>${escapeHtml(r.part1.score)}</strong></span>
            <span>P.II: <strong>${escapeHtml(r.part2.score)}</strong></span>
            <span>P.III: <strong>${escapeHtml(r.part3.score)}</strong></span>
            ${essayChip}
          </div>
        </article>`;
      })
      .join('');
  }
}

async function copyZaloQuickReport() {
  const exam = getActiveExam();
  const results = getClassFilteredResults(exam);
  if (!exam || results.length === 0) {
    return showToast('Chưa có bài chấm nào trong nhóm đang chọn để tạo báo cáo.');
  }

  const tpl = getTemplate(exam.templateId);
  const maxScore = calculateMaxScore(exam.scoringConfig, tpl).total || 10;
  const total = results.length;
  const errorCount = results.filter((r) => r.needsReview).length;

  let sum = 0;
  let maxRec = results[0];
  let minRec = results[0];
  let good8 = 0;
  let mid5 = 0;
  let below5 = 0;

  for (const r of results) {
    const s = Number(r.totalScore) || 0;
    sum += s;
    if (s > (Number(maxRec.totalScore) || 0)) maxRec = r;
    if (s < (Number(minRec.totalScore) || 0)) minRec = r;
    if (s >= 8) good8++;
    else if (s >= 5) mid5++;
    else below5++;
  }

  const avg = (sum / total).toFixed(2);
  const pct = (n) => Math.round((n / total) * 100);
  const fmtStudent = (r) => [r.sbd, r.studentName].filter(Boolean).join(' - ') || 'Chưa rõ';
  const subjectPart = exam.subject ? ` (${exam.subject})` : '';

  const clsLbl = getActiveScoreClassLabel();
  const clsLine = clsLbl ? `• Lớp: ${clsLbl}` : null;
  const reportText = [
    `📊 BÁO CÁO KẾT QUẢ CHẤM THI OMR`,
    `• Kỳ thi: ${exam.name}${subjectPart}`,
    ...(clsLine ? [clsLine] : []),
    `• Sĩ số đã chấm: ${total} bài${errorCount > 0 ? ` (Cần kiểm tra: ${errorCount})` : ''}`,
    `• Điểm trung bình: ${avg} / ${maxScore}`,
    `• Điểm cao nhất: ${maxRec.totalScore}đ (${fmtStudent(maxRec)})`,
    `• Điểm thấp nhất: ${minRec.totalScore}đ (${fmtStudent(minRec)})`,
    `• Phân loại: Khá/Giỏi (>=8đ): ${good8} (${pct(good8)}%) | TB (5–<8đ): ${mid5} (${pct(mid5)}%) | Dưới TB (<5đ): ${below5} (${pct(below5)}%)`
  ].join('\n');

  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(reportText);
    } else {
      const ta = document.createElement('textarea');
      ta.value = reportText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast('Đã sao chép báo cáo nhanh — bạn có thể dán trực tiếp vào nhóm Zalo.');
  } catch {
    showToast('Trình duyệt không cho phép sao chép tự động. Vui lòng cấp quyền bảng nhớ tạm hoặc xuất báo cáo Excel (CSV).');
  }
}

function exportPracticeAnswerKeyFile() {
  const exam = getActiveExam();
  if (!exam) return;
  const tpl = getTemplate(exam.templateId);
  const payload = {
    type: 'omr_practice_answer_key',
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    exam: {
      name: exam.name,
      subject: exam.subject || '',
      templateId: exam.templateId,
      singleExamCodeMode: Boolean(exam.singleExamCodeMode),
      scoringConfig: exam.scoringConfig,
      answerKeys: exam.answerKeys || {}
    },
    customTemplate: tpl?.isCustom ? tpl : null
  };

  const fileName = `${sanitizeFileSegment(exam.name, 'dap_an_luyen_tap')}.key.json`;
  downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), fileName);
  showToast(`Đã xuất tệp đáp án luyện tập ${fileName} (không kèm danh sách lớp và bảng điểm).`);
}

function handleImportPracticeKeyFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      if (parsed?.type !== 'omr_practice_answer_key' || !parsed?.exam?.answerKeys) {
        throw new Error('Tệp không đúng định dạng đáp án luyện tập (.key.json). Vui lòng chọn đúng tệp do ứng dụng xuất ra.');
      }
      if (parsed.customTemplate) {
        saveCustomTemplate(parsed.customTemplate);
        populateTemplateSelects();
      }
      const ex = parsed.exam;
      const newExam = {
        id: `exam_${Date.now()}`,
        name: `${ex.name || 'Đề luyện tập'} (Tự chấm)`,
        subject: ex.subject || '',
        templateId: ex.templateId || 'thpt_2025_3_phan',
        singleExamCodeMode: Boolean(ex.singleExamCodeMode),
        scoringConfig: ex.scoringConfig || createDefaultScoringConfig(getTemplate(ex.templateId || 'thpt_2025_3_phan')),
        answerKeys: ex.answerKeys,
        roster: [],
        results: [],
        activeExamCode: Object.keys(ex.answerKeys)[0] || '101'
      };
      state.exams.unshift(newExam);
      state.activeExamId = newExam.id;
      state.activeCodeByExam[newExam.id] = newExam.activeExamCode;
      saveState();
      renderAll();
      showToast(`Đã nạp đáp án luyện tập "${ex.name}" (${Object.keys(ex.answerKeys).length} mã đề). Bạn có thể chuyển sang mục Chấm điểm ngay.`);
    } catch (err) {
      showToast(`Không thể nạp tệp đáp án: ${err.message}`);
    }
  };
  reader.readAsText(file);
}

function exportScoresToCSV() {
  const exam = getActiveExam();
  const exportRows = getClassFilteredResults(exam);
  if (!exam || !exportRows.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để xuất báo cáo Excel (CSV).');

  const csvCell = (v, preserveLeadingZero = false) => {
    let s = String(v ?? '');
    if (preserveLeadingZero && /^0\d+$/.test(s)) {
      return '"=""' + s + '"""';
    }
    if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const headers = ['STT', 'SBD', 'Họ và tên', 'Lớp', 'Mã đề', 'Điểm Phần I', 'Điểm Phần II', 'Điểm Phần III', 'Điểm Tự luận', 'Tổng điểm', 'Trạng thái', 'Cảnh báo'];
  const rows = exportRows.map((r, idx) => [
    idx + 1, r.sbd, r.studentName || '', r.className || '', r.examCode,
    r.part1.score, r.part2.score, r.part3.score, r.essayScore != null ? r.essayScore : '', r.totalScore,
    r.needsReview ? 'Cần kiểm tra' : 'Hợp lệ',
    (r.smartWarnings || []).join(' | ')
  ]);

  const csvLines = [
    headers.map((h) => csvCell(h, false)).join(','),
    ...rows.map((row) => row.map((cell, ci) => csvCell(cell, ci === 1 || ci === 4)).join(','))
  ];
  const csvContent = '\uFEFF' + csvLines.join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const clsSuffix = getActiveScoreClassLabel() ? `_${sanitizeFileSegment(getActiveScoreClassLabel(), 'lop')}` : '';
  downloadBlob(blob, `${sanitizeFileSegment(exam.name, 'bang_diem')}${clsSuffix}.csv`);
  showToast('Đã xuất báo cáo bảng điểm (.csv) — bạn có thể mở trực tiếp bằng Excel.');
}

async function exportScoresToExcelXlsx() {
  const exam = getActiveExam();
  const exportRows = getClassFilteredResults(exam);
  if (!exam || !exportRows.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để xuất Excel (.xlsx).');
  try {
    const fileName = await exportScoresXlsx(exam, exportRows, getActiveScoreClassLabel() || '');
    showToast(`Đã xuất bảng điểm Excel: ${fileName}`);
  } catch (err) {
    showToast(err.message || 'Không thể xuất file Excel (.xlsx).');
  }
}

async function exportStatsToExcelXlsx() {
  const exam = getActiveExam();
  const exportRows = getClassFilteredResults(exam);
  if (!exam || !exportRows.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để xuất thống kê Excel (.xlsx).');
  try {
    const fileName = await exportStatsXlsx(exam, exportRows, getActiveScoreClassLabel() || '');
    showToast(`Đã xuất file thống kê Excel (4 trang): ${fileName}`);
  } catch (err) {
    showToast(err.message || 'Không thể xuất file thống kê Excel (.xlsx).');
  }
}

/**
 * Cải tiến 6: Xuất gói ảnh phiếu trả bài cá nhân (.zip)
 * Tên file: [SBD]_[HoTen]_[Diem]d.jpg + khung tổng kết điểm ở góc trên cùng
 */
async function exportGradedImagesZip() {
  const exam = getActiveExam();
  const zipResults = getClassFilteredResults(exam);
  if (!exam || !zipResults.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để tải ảnh.');
  if (typeof window.JSZip === 'undefined') return showToast('Chức năng nén gói ảnh (.zip) chưa sẵn sàng. Vui lòng kiểm tra kết nối mạng và tải lại trang.');

  const zip = new window.JSZip();
  const tpl = getTemplate(exam.templateId);
  const usedNames = new Map();
  let count = 0;

  showToast('Đang tạo gói ảnh phiếu trả bài (.zip), vui lòng chờ trong giây lát...');
  for (const r of zipResults) {
    const dataUrl = await getSheetImage(r.id);
    if (!dataUrl) continue;
    const blob = await renderGradedSheetToBlob(
      dataUrl,
      tpl,
      r,
      r,
      { name: r.studentName, className: r.className, sbd: r.sbd, examSubject: exam.subject, examName: exam.name }
    );
    if (!blob) continue;

    const sbdSeg = sanitizeFileSegment(r.sbd, 'NoSBD');
    const nameSeg = sanitizeFileSegment(r.studentName, 'ThiSinh');
    const scoreSeg = String(r.totalScore ?? 0);
    const baseName = `${sbdSeg}_${nameSeg}_${scoreSeg}d`;
    const dupIdx = (usedNames.get(baseName) || 0) + 1;
    usedNames.set(baseName, dupIdx);
    const finalName = dupIdx === 1 ? `${baseName}.jpg` : `${baseName}_${dupIdx}.jpg`;

    zip.file(finalName, blob);
    count++;
  }

  if (count === 0) return showToast('Chưa có ảnh phiếu trả lời nào được lưu trên thiết bị để nén.');

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const clsSuffix = getActiveScoreClassLabel() ? `-${sanitizeFileSegment(getActiveScoreClassLabel(), 'lop')}` : '';
  downloadBlob(zipBlob, `tra-bai-${sanitizeFileSegment(exam.name, 'ky-thi')}${clsSuffix}.zip`);
  showToast(`Đã tải xuống ${count} ảnh phiếu trả bài cá nhân (.zip).`);
}

function exportScoresToTxt() {
  const exam = getActiveExam();
  const exportRows = getClassFilteredResults(exam);
  if (!exam || !exportRows.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để xuất TXT.');
  try {
    const fileName = exportScoresTxt(exam, exportRows, getActiveScoreClassLabel() || '');
    showToast(`Đã xuất bảng điểm văn bản: ${fileName}`);
  } catch (err) {
    showToast(err.message || 'Không thể xuất file TXT.');
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được dữ liệu ảnh phiếu.'));
    reader.readAsDataURL(blob);
  });
}

function loadImageDimensions(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || img.width || 1200, h: img.naturalHeight || img.height || 1700 });
    img.onerror = () => reject(new Error('Không đọc được kích thước ảnh.'));
    img.src = dataUrl;
  });
}

async function exportGradedSheetsPdf() {
  const exam = getActiveExam();
  const pdfResults = getClassFilteredResults(exam);
  if (!exam || !pdfResults.length) return showToast('Chưa có bài chấm nào trong lớp đang chọn để xuất PDF.');
  const jsPDFCtor = window.jspdf?.jsPDF;
  if (!jsPDFCtor) return showToast('Thư viện xuất PDF chưa sẵn sàng. Vui lòng tải lại trang.');

  const btn = document.getElementById('btn-export-pdf');
  const origLabel = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = `Đang tạo PDF (0/${pdfResults.length})...`;
  }

  try {
    const doc = new jsPDFCtor({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });
    const pageW = 210;
    const pageH = 297;
    const margin = 6;
    const maxW = pageW - margin * 2;
    const maxH = pageH - margin * 2;
    const tpl = getTemplate(exam.templateId);
    let count = 0;

    showToast(`Đang ghép ${pdfResults.length} phiếu trả bài vào file PDF A4...`);
    for (let i = 0; i < pdfResults.length; i++) {
      const r = pdfResults[i];
      if (btn) btn.textContent = `Đang tạo PDF (${i + 1}/${pdfResults.length})...`;
      const rawDataUrl = await getSheetImage(r.id);
      if (!rawDataUrl) continue;
      const blob = await renderGradedSheetToBlob(
        rawDataUrl,
        tpl,
        r,
        r,
        { name: r.studentName, className: r.className, sbd: r.sbd, examSubject: exam.subject, examName: exam.name }
      );
      if (!blob) continue;

      const jpegUrl = await blobToDataUrl(blob);
      const { w, h } = await loadImageDimensions(jpegUrl);
      const scale = Math.min(maxW / w, maxH / h);
      const drawW = w * scale;
      const drawH = h * scale;
      const x = (pageW - drawW) / 2;
      const y = (pageH - drawH) / 2;

      if (count > 0) doc.addPage('a4', 'portrait');
      doc.addImage(jpegUrl, 'JPEG', x, y, drawW, drawH, undefined, 'MEDIUM');
      count++;
    }

    if (count === 0) {
      showToast('Chưa có ảnh phiếu trả lời nào được lưu trên thiết bị để xuất PDF.');
      return;
    }

    const clsSuffix = getActiveScoreClassLabel() ? `-${sanitizeFileSegment(getActiveScoreClassLabel(), 'lop')}` : '';
    const fileName = `phieu-tra-bai-${sanitizeFileSegment(exam.name, 'ky-thi')}${clsSuffix}.pdf`;
    doc.save(fileName);
    showToast(`Đã xuất ${count} phiếu trả bài vào file PDF A4: ${fileName}`);
  } catch (err) {
    showToast(`Không thể xuất file PDF: ${err.message || err}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = origLabel || 'Xuất phiếu trả bài (.pdf)';
    }
  }
}


// ============================================================================
// 8. CẢI TIẾN 3: MODAL SAO LƯU & KHÔI PHỤC 100% DỮ LIỆU LOCALSTORAGE (.JSON)
// ============================================================================

function openBackupModal() {
  pendingBackupPayload = null;
  document.getElementById('backup-import-confirm').classList.add('hidden');
  document.getElementById('backup-modal').classList.remove('hidden');
}

function closeBackupModal() {
  pendingBackupPayload = null;
  document.getElementById('backup-modal').classList.add('hidden');
}

function exportFullBackupJSON() {
  const payload = {
    schema: 'omr_grader_pwa_backup',
    version: 4,
    exportedAt: new Date().toISOString(),
    appState: state,
    customTemplates: getCustomTemplates(),
    calibrations: getAllCalibrations()
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `omr-full-backup-${new Date().toISOString().slice(0, 10)}.json`);
  showToast('Đã xuất tệp sao lưu toàn bộ dữ liệu (.json).');
}

function exportFullBackupTXT() {
  const payload = {
    schema: 'omr_grader_pwa_backup',
    version: 4,
    exportedAt: new Date().toISOString(),
    appState: state,
    customTemplates: getCustomTemplates(),
    calibrations: getAllCalibrations()
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'text/plain;charset=utf-8' });
  downloadBlob(blob, `omr-full-backup-${new Date().toISOString().slice(0, 10)}.txt`);
  showToast('Đã xuất tệp sao lưu toàn bộ dữ liệu (.txt) — dễ gửi qua Zalo / điện thoại.');
}

function handleBackupFileSelected(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const appState = parsed?.appState || (Array.isArray(parsed?.exams) ? parsed : null);
      if (!appState || !Array.isArray(appState.exams)) {
        throw new Error('Tệp sao lưu không chứa danh sách kỳ thi hợp lệ. Vui lòng chọn đúng tệp sao lưu (.json) đã xuất từ ứng dụng.');
      }

      const customTemplates = parsed?.customTemplates && typeof parsed.customTemplates === 'object' ? parsed.customTemplates : {};
      const calibrations = parsed?.calibrations && typeof parsed.calibrations === 'object' ? parsed.calibrations : {};

      const examCount = appState.exams.length;
      const studentCount = appState.exams.reduce((sum, e) => sum + (e.roster?.length || 0), 0);
      const resultCount = appState.exams.reduce((sum, e) => sum + (e.results?.length || 0), 0);
      const customTplCount = Object.keys(customTemplates).length;
      const calCount = Object.keys(calibrations).length;

      pendingBackupPayload = { appState, customTemplates, calibrations, counts: { examCount, studentCount, resultCount, customTplCount, calCount } };

      document.getElementById('backup-import-summary').innerHTML = `
        <div>• Kỳ thi: <strong>${examCount}</strong> • Học sinh: <strong>${studentCount}</strong> • Bài đã chấm: <strong>${resultCount}</strong></div>
        <div>• Mẫu phiếu tự thiết kế: <strong>${customTplCount}</strong> • Tọa độ căn chỉnh: <strong>${calCount}</strong></div>
      `;
      document.getElementById('backup-import-confirm').classList.remove('hidden');
    } catch (err) {
      pendingBackupPayload = null;
      document.getElementById('backup-import-confirm').classList.add('hidden');
      showToast(`Không thể đọc tệp sao lưu: ${err.message}`);
    }
  };
  reader.readAsText(file);
}

function applyPendingBackupRestore() {
  if (!pendingBackupPayload) return;
  const mode = document.querySelector('input[name="restore-mode"]:checked')?.value || 'merge';
  const { appState, customTemplates, calibrations, counts } = pendingBackupPayload;

  if (mode === 'overwrite') {
    state = appState;
    try {
      localStorage.setItem('omr_custom_templates_v1', JSON.stringify(customTemplates));
      localStorage.setItem('omr_template_calibrations_v1', JSON.stringify(calibrations));
    } catch {}
    importTemplatesAndCalibrations(customTemplates, calibrations);
  } else {
    // Gộp thêm (Merge): giữ kỳ thi cũ, cập nhật hoặc thêm kỳ thi mới theo ID
    const examMap = new Map(state.exams.map((e) => [e.id, e]));
    appState.exams.forEach((incoming) => {
      if (examMap.has(incoming.id)) {
        const clone = { ...incoming, id: `${incoming.id}_imp_${Date.now().toString(36)}` };
        examMap.set(clone.id, clone);
      } else {
        examMap.set(incoming.id, incoming);
      }
    });
    state.exams = Array.from(examMap.values());
    state.activeCodeByExam = { ...(state.activeCodeByExam || {}), ...(appState.activeCodeByExam || {}) };
    importTemplatesAndCalibrations(customTemplates, calibrations);
  }

  state.activeCodeByExam = state.activeCodeByExam || {};
  saveState();
  renderAll();
  closeBackupModal();
  showToast(
    `Đã ${mode === 'overwrite' ? 'ghi đè' : 'gộp thêm'}: ${counts.examCount} kỳ thi, ${counts.resultCount} bài chấm, ${counts.customTplCount} mẫu phiếu, ${counts.calCount} căn chỉnh!`
  );
}

// ============================================================================
// 9. CẢI TIẾN 7: TỰ ĐỘNG CẬP NHẬT PHIÊN BẢN MỚI (SW + BANNER)
// ============================================================================

function showUpdateBanner(worker) {
  waitingServiceWorker = worker;
  const banner = document.getElementById('pwa-update-banner');
  if (banner) banner.classList.remove('hidden');
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          showUpdateBanner(reg.waiting);
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdateBanner(newWorker);
            }
          });
        });

        // Chủ động kiểm tra bản mới mỗi khi người dùng quay lại ứng dụng
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => {});
          }
        });
      })
      .catch((err) => console.warn('SW:', err));
  });
}

// ============================================================================
// 10. GẮN TOÀN BỘ SỰ KIỆN
// ============================================================================

function bindEvents() {
  document.querySelectorAll('.nav-tab-btn').forEach((btn) => btn.addEventListener('click', () => switchMainTab(btn.dataset.tab)));
  document.querySelectorAll('.subtab-btn').forEach((btn) => btn.addEventListener('click', () => switchSubTab(btn.dataset.subtab)));
  document.querySelectorAll('.scan-mode-btn').forEach((btn) => btn.addEventListener('click', () => switchScanMode(btn.dataset.scanMode)));
  document.querySelectorAll('.tpl-mode-btn').forEach((btn) => btn.addEventListener('click', () => switchTemplateTabMode(btn.dataset.tplMode)));

  // Banner cập nhật phiên bản mới
  document.getElementById('pwa-update-banner')?.addEventListener('click', () => {
    if (waitingServiceWorker) {
      waitingServiceWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  });

  // Modal Sao lưu & Nạp dữ liệu
  // v2.2.0: Hộp thoại Hướng dẫn nhanh 3 bước & nút ? trên header
  document.getElementById('btn-open-onboarding')?.addEventListener('click', openOnboardingModal);
  document.getElementById('btn-close-onboarding')?.addEventListener('click', () => closeOnboardingModal(false));
  document.getElementById('btn-onboarding-done')?.addEventListener('click', () => closeOnboardingModal(true));
  document.getElementById('onboarding-modal')?.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'onboarding-modal') closeOnboardingModal(false);
  });
  document.getElementById('btn-open-backup-modal')?.addEventListener('click', openBackupModal);
  document.getElementById('btn-open-backup-modal-tab4')?.addEventListener('click', openBackupModal);
  document.getElementById('btn-close-backup-modal')?.addEventListener('click', closeBackupModal);
  document.getElementById('backup-modal')?.addEventListener('click', (e) => {
    if (e.target.id === 'backup-modal') closeBackupModal();
  });
  document.getElementById('btn-modal-export-json')?.addEventListener('click', exportFullBackupJSON);
  document.getElementById('btn-modal-export-txt')?.addEventListener('click', exportFullBackupTXT);
  document.getElementById('input-modal-import-json')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleBackupFileSelected(file);
    e.target.value = '';
  });
  document.getElementById('btn-cancel-import-confirm')?.addEventListener('click', () => {
    pendingBackupPayload = null;
    document.getElementById('backup-import-confirm').classList.add('hidden');
  });
  document.getElementById('btn-apply-import-confirm')?.addEventListener('click', applyPendingBackupRestore);

  // Tab 1
  document.getElementById('exam-selector')?.addEventListener('change', (e) => {
    state.activeExamId = e.target.value;
    activeResultId = null;
    document.getElementById('graded-viewer-card').classList.add('hidden');
    saveState();
    renderAll();
  });

  const createForm = document.getElementById('form-create-exam');
  document.getElementById('btn-open-create-exam')?.addEventListener('click', () => {
    createForm.classList.toggle('hidden');
    if (!createForm.classList.contains('hidden')) {
      document.getElementById('new-exam-name').focus();
      const select = document.getElementById('new-exam-template');
      const lastTemplate = getActiveExam()?.templateId;
      if (select && lastTemplate) select.value = lastTemplate;
    }
  });
  document.getElementById('btn-cancel-create-exam')?.addEventListener('click', () => createForm.classList.add('hidden'));

  createForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('new-exam-name').value.trim();
    const subject = document.getElementById('new-exam-subject').value.trim();
    const templateId = document.getElementById('new-exam-template').value;
    if (!name) return;
    const tpl = getTemplate(templateId);
    const id = `exam_${Date.now()}`;
    state.exams.unshift({
      id, name, subject, templateId,
      singleExamCodeMode: false,
      createdAt: new Date().toISOString(),
      scoringConfig: createDefaultScoringConfig(tpl),
      answerKeys: { '101': createEmptyAnswerKey() },
      roster: [],
      results: []
    });
    state.activeExamId = id;
    state.activeCodeByExam[id] = '101';
    saveState();
    createForm.reset();
    createForm.classList.add('hidden');
    renderAll();
    showToast(`Đã tạo kỳ thi "${name}".`);
  });

  document.getElementById('btn-delete-exam')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    if (state.exams.length <= 1) return showToast('Cần giữ lại ít nhất 1 kỳ thi.');
    if (!confirm(`Xóa kỳ thi "${exam.name}"?`)) return;
    state.exams = state.exams.filter((e) => e.id !== exam.id);
    // Dọn ảnh phiếu của kỳ thi đã xóa (giữ ảnh còn được bản sao gộp dùng)
    const stillUsed = new Set(state.exams.flatMap((e) => (e.results || []).map((r) => r.id)));
    (exam.results || []).filter((r) => !stillUsed.has(r.id)).forEach((r) => deleteSheetImage(r.id));
    state.activeExamId = state.exams[0].id;
    saveState();
    renderAll();
    showToast('Đã xóa kỳ thi.');
  });

  ['cfg-p1-count', 'cfg-p1-points', 'cfg-p2-count', 'cfg-p2-s1', 'cfg-p2-s2', 'cfg-p2-s3', 'cfg-p2-s4', 'cfg-p3-count', 'cfg-p3-points'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => {
      updateLiveMaxScorePreview(getTemplate(document.getElementById('cfg-exam-template').value));
    });
  });

  document.getElementById('cfg-exam-template')?.addEventListener('change', (e) => {
    const tpl = getTemplate(e.target.value);
    const exam = getActiveExam();
    if (!exam) return;
    exam.templateId = tpl.id;
    exam.scoringConfig = createDefaultScoringConfig(tpl);
    renderExamConfig(exam);
  });

  document.getElementById('btn-save-config')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const tpl = getTemplate(document.getElementById('cfg-exam-template').value);
    exam.name = document.getElementById('cfg-exam-name').value.trim() || exam.name;
    exam.subject = document.getElementById('cfg-exam-subject').value.trim();
    exam.templateId = tpl.id;
    exam.singleExamCodeMode = document.getElementById('cfg-single-code-mode').checked;
    exam.scoringConfig = readConfigInputs(tpl);
    refreshAllDuplicateWarnings(exam);
    saveState();
    renderAll();
    showToast('Đã lưu cấu hình & thang điểm.');
  });

  // Quét phiếu làm đáp án gốc
  document.getElementById('input-scan-answer-key')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleScanMasterAnswerKey(file);
    e.target.value = '';
  });

  // Modal xác nhận phiếu đáp án mẫu (OMR)
  document.getElementById('btn-close-key-preview')?.addEventListener('click', closeAnswerKeyPreviewModal);
  document.getElementById('btn-cancel-key-preview')?.addEventListener('click', closeAnswerKeyPreviewModal);
  document.getElementById('btn-confirm-key-preview')?.addEventListener('click', applyPendingScannedKey);

  // Modal Dán chuỗi thông minh & OCR Tesseract.js
  document.getElementById('btn-open-ocr-paste-modal')?.addEventListener('click', () => {
    document.getElementById('ocr-paste-key-modal')?.classList.remove('hidden');
    updateOcrParsePreview();
  });
  document.getElementById('btn-close-ocr-modal')?.addEventListener('click', () => {
    document.getElementById('ocr-paste-key-modal')?.classList.add('hidden');
  });
  document.getElementById('btn-cancel-ocr-modal')?.addEventListener('click', () => {
    document.getElementById('ocr-paste-key-modal')?.classList.add('hidden');
  });
  document.getElementById('btn-clear-ocr-text')?.addEventListener('click', () => {
    const ta = document.getElementById('ocr-paste-textarea');
    if (ta) ta.value = '';
    updateOcrParsePreview();
  });
  document.getElementById('ocr-paste-textarea')?.addEventListener('input', updateOcrParsePreview);
  document.getElementById('input-ocr-key-image')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleOcrAnswerKeyImage(file);
    e.target.value = '';
  });
  document.getElementById('btn-apply-ocr-keys')?.addEventListener('click', applyOcrParsedKeys);

  document.getElementById('btn-add-code')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const input = document.getElementById('input-new-code');
    const code = input.value.trim();
    if (!code) return showToast('Nhập mã đề trước.');
    if (!exam.answerKeys[code]) exam.answerKeys[code] = createEmptyAnswerKey();
    state.activeCodeByExam[exam.id] = code;
    input.value = '';
    saveState();
    renderAnswerKeysSection(exam);
  });

  document.getElementById('exam-code-pills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.code-pill-btn');
    if (!btn) return;
    const exam = getActiveExam();
    if (!exam) return;
    state.activeCodeByExam[exam.id] = btn.dataset.code;
    saveState();
    renderAnswerKeysSection(exam);
  });

  document.getElementById('btn-delete-code')?.addEventListener('click', () => {
    const exam = getActiveExam();
    const activeCode = getActiveExamCode(exam);
    if (!exam || !activeCode) return;
    if (!confirm(`Xóa đáp án mã đề ${activeCode}?`)) return;
    delete exam.answerKeys[activeCode];
    delete state.activeCodeByExam[exam.id];
    saveState();
    renderAnswerKeysSection(exam);
  });

  const excelPanel = document.getElementById('excel-paste-panel');
  document.getElementById('btn-toggle-excel-paste')?.addEventListener('click', () => excelPanel.classList.toggle('hidden'));
  document.getElementById('btn-cancel-excel-paste')?.addEventListener('click', () => excelPanel.classList.add('hidden'));
  document.getElementById('btn-apply-excel-paste')?.addEventListener('click', handleApplyExcelPaste);

  const editor = document.getElementById('answer-editor-container');
  editor.addEventListener('click', (e) => {
    const exam = getActiveExam();
    const code = getActiveExamCode(exam);
    if (!exam || !code) return;
    const keyObj = exam.answerKeys[code];
    const p1Btn = e.target.closest('[data-p1-q]');
    if (p1Btn) {
      const q = p1Btn.dataset.p1Q;
      keyObj.part1[q] = keyObj.part1[q] === p1Btn.dataset.opt ? '' : p1Btn.dataset.opt;
      saveState();
      renderAnswerKeysSection(exam);
      return;
    }
    const p2Btn = e.target.closest('[data-p2-q]');
    if (p2Btn) {
      const q = p2Btn.dataset.p2Q;
      const sub = p2Btn.dataset.sub;
      keyObj.part2[q] = keyObj.part2[q] || {};
      keyObj.part2[q][sub] = keyObj.part2[q][sub] === p2Btn.dataset.val ? '' : p2Btn.dataset.val;
      saveState();
      renderAnswerKeysSection(exam);
    }
  });

  editor.addEventListener('input', (e) => {
    const p3Input = e.target.closest('[data-p3-q]');
    if (!p3Input) return;
    const exam = getActiveExam();
    const code = getActiveExamCode(exam);
    if (!exam || !code) return;
    const q = p3Input.dataset.p3Q;
    const val = p3Input.value.trim();
    exam.answerKeys[code].part3[q] = val;
    saveState();
    const hintEl = document.getElementById(`p3-hint-${q}`);
    if (hintEl) {
      const parsed = normalizeNumericAnswer(val);
      hintEl.innerHTML = val
        ? parsed.valid ? `<span class="text-emerald-600">= ${escapeHtml(parsed.numericValue)}</span>` : '<span class="text-rose-600">Sai định dạng</span>'
        : '<span class="text-slate-400">VD: -2,5</span>';
    }
  });

  document.getElementById('btn-import-roster')?.addEventListener('click', handleImportRoster);
  document.getElementById('input-roster-file')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleRosterFile(file);
  });
  document.getElementById('btn-export-roster-template-xlsx')?.addEventListener('click', async () => {
    const exam = getActiveExam();
    if (!exam) return;
    try {
      const name = await exportRosterTemplateXlsx(exam);
      showToast(`Đã tải file mẫu Excel danh sách: ${name}`);
    } catch (err) {
      showToast(err.message || 'Không tạo được file Excel mẫu.');
    }
  });
  document.getElementById('btn-export-roster-template-docx')?.addEventListener('click', async () => {
    const exam = getActiveExam();
    if (!exam) return;
    try {
      const name = await exportRosterTemplateDocx(exam);
      showToast(`Đã tải file mẫu Word danh sách: ${name}`);
    } catch (err) {
      showToast(err.message || 'Không tạo được file Word mẫu.');
    }
  });
  document.getElementById('btn-export-roster-template-csv')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const name = exportRosterTemplateCsv(exam);
    showToast(`Đã tải file mẫu CSV danh sách: ${name}`);
  });
  document.getElementById('btn-export-roster-template-txt')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const name = exportRosterTemplateTxt(exam);
    showToast(`Đã tải file mẫu TXT danh sách: ${name}`);
  });
  document.getElementById('roster-search')?.addEventListener('input', () => renderRosterTable(getActiveExam()));
  document.getElementById('btn-clear-roster')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam || !exam.roster?.length) return;
    if (!confirm('Xóa toàn bộ danh sách thí sinh?')) return;
    exam.roster = [];
    saveState();
    renderRosterTable(exam);
  });
  document.getElementById('roster-table-body')?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('[data-del-sbd]');
    if (!delBtn) return;
    const exam = getActiveExam();
    if (!exam) return;
    const targetKey = rosterEntryKey(delBtn.dataset.delClass || '', delBtn.dataset.delSbd || '');
    exam.roster = exam.roster.filter((st) => rosterEntryKey(st.className, st.sbd) !== targetKey);
    refreshAllDuplicateWarnings(exam);
    saveState();
    renderRosterTable(exam);
    renderGradeClassBar(exam);
    renderScoresDashboard();
  });

  // Tab 2
  document.getElementById('input-omr-files')?.addEventListener('change', (e) => {
    if (e.target.files?.length) processBatchFiles(e.target.files);
    e.target.value = '';
  });
  document.getElementById('input-omr-capture')?.addEventListener('change', (e) => {
    if (e.target.files?.length) processBatchFiles(e.target.files);
    e.target.value = '';
  });

  const dropzone = document.getElementById('omr-dropzone');
  ['dragenter', 'dragover'].forEach((evt) => dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add('dropzone-active'); }));
  ['dragleave', 'drop'].forEach((evt) => dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove('dropzone-active'); }));
  dropzone.addEventListener('drop', async (e) => {
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length) processBatchFiles(files);
  });

  window.addEventListener('paste', (e) => {
    if (!document.getElementById('tab-scan')?.classList.contains('active')) return;
    const imgFiles = Array.from(e.clipboardData?.items || []).filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean);
    if (imgFiles.length) { e.preventDefault(); processBatchFiles(imgFiles); }
  });

  document.getElementById('btn-start-camera')?.addEventListener('click', () => startCamera());
  document.getElementById('btn-switch-lens')?.addEventListener('click', async () => {
    if (rearCameraDevices.length < 2) return;
    const currIdx = rearCameraDevices.findIndex((d) => d.deviceId === activeCameraDeviceId);
    const nextDev = rearCameraDevices[(currIdx + 1) % rearCameraDevices.length];
    if (!nextDev) return;
    setSavedCameraLensId(nextDev.deviceId);
    stopCamera('Đang chuyển ống kính camera...');
    await startCamera(nextDev.deviceId);
    showToast(`Đã chuyển sang ống kính: ${nextDev.label || `Camera ${((currIdx + 1) % rearCameraDevices.length) + 1}`}`);
  });
  const wideBox = document.getElementById('toggle-wide-camera');
  if (wideBox) {
    try { wideBox.checked = localStorage.getItem('omr_toggle-wide-camera') === '1'; } catch {}
    wideBox.addEventListener('change', async () => {
      try { localStorage.setItem('omr_toggle-wide-camera', wideBox.checked ? '1' : '0'); } catch {}
      if (cameraStream) {
        stopCamera(wideBox.checked ? 'Đang chuyển sang camera góc rộng...' : 'Đang chuyển sang camera chuẩn...');
        await startCamera();
      }
    });
  }
  document.getElementById('btn-stop-camera')?.addEventListener('click', () => stopCamera());
  document.getElementById('btn-manual-snap')?.addEventListener('click', snapAndGradeFromCamera);
  document.getElementById('btn-resume-scan')?.addEventListener('click', resumeCameraScan);
  updateScanCount();
  document.querySelector('[data-scan-mode="camera"]')?.addEventListener('click', updateScanCount);
  document.querySelectorAll('[data-dup]').forEach((b) => b.addEventListener('click', () => resolveDuplicate(b.dataset.dup)));
  document.getElementById('btn-torch')?.addEventListener('click', async (e) => {
    const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
    const ok = await setCameraTorch(on, { isAuto: false });
    if (!ok) showToast('Thiết bị hoặc trình duyệt hiện tại không hỗ trợ bật đèn flash camera.');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && cameraStream) {
      stopCamera('Camera đã tự tắt khi bạn chuyển ứng dụng hoặc tắt màn hình. Bấm "Bật camera" để quét tiếp.');
    } else if (document.visibilityState === 'visible' && cameraStream) {
      keepScreenOn();
    }
  });
  document.getElementById('btn-last-result')?.addEventListener('click', async () => {
    const id = document.getElementById('btn-last-result').dataset.id;
    if (id) await openResultInViewer(id);
    showCameraResult();
  });
  document.querySelectorAll('input[name="after-scan"]').forEach((el) => {
    try { el.checked = el.value === (localStorage.getItem(AFTER_SCAN_KEY) || 'next'); } catch {}
    el.addEventListener('change', () => { try { localStorage.setItem(AFTER_SCAN_KEY, el.value); } catch {} });
  });

  document.getElementById('review-queue-list')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-result]');
    if (btn) openResultInViewer(btn.dataset.openResult);
  });
  const handleScoresListClick = (e) => {
    const delBtn = e.target.closest('[data-delete-result]');
    if (delBtn) return deleteResults([delBtn.dataset.deleteResult]);
    const box = e.target.closest('[data-select-result]');
    if (box) {
      if (box.checked) selectedResultIds.add(box.dataset.selectResult);
      else selectedResultIds.delete(box.dataset.selectResult);
      return updateBulkBar();
    }
    if (e.target.closest('[data-row-actions]')) return;
    const item = e.target.closest('[data-open-result]');
    if (!item) return;
    openResultFromScores(item.dataset.openResult);
  };
  document.getElementById('scores-table-body')?.addEventListener('click', handleScoresListClick);
  document.getElementById('scores-card-list')?.addEventListener('click', handleScoresListClick);

  document.getElementById('btn-viewer-prev')?.addEventListener('click', () => navigateViewer(-1));
  document.getElementById('btn-viewer-next')?.addEventListener('click', () => navigateViewer(1));
  document.getElementById('btn-viewer-close')?.addEventListener('click', closeResultViewer);

  document.addEventListener('keydown', (e) => {
    const card = document.getElementById('graded-viewer-card');
    if (!card || card.classList.contains('hidden') || !activeResultId) return;
    if (document.querySelector('.modal-backdrop:not(.hidden)')) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const activeEl = document.activeElement;
    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT' || activeEl.isContentEditable)) {
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      navigateViewer(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      navigateViewer(1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeResultViewer();
    }
  });

  // Vuốt trái/phải đổi bài trong màn hình xem bài (bỏ qua khi phóng to hoặc chạm trên ảnh phiếu/ô nhập)
  (() => {
    const card = document.getElementById('graded-viewer-card');
    if (!card) return;
    let swipeStart = null;
    card.addEventListener('touchstart', (e) => {
      swipeStart = null;
      if (e.touches.length !== 1) return;
      if (window.visualViewport && window.visualViewport.scale > 1.05) return;
      if (e.target.closest('input, textarea, select, [type="range"], #result-overlay-canvas, [data-no-swipe]')) return;
      let node = e.target;
      while (node && node !== card) {
        if (node.scrollWidth > node.clientWidth + 4) return;
        node = node.parentElement;
      }
      const t = e.touches[0];
      swipeStart = { x: t.clientX, y: t.clientY, time: Date.now() };
    }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      if (e.touches.length > 1) swipeStart = null;
    }, { passive: true });
    card.addEventListener('touchend', (e) => {
      if (!swipeStart) return;
      const start = swipeStart;
      swipeStart = null;
      if (window.visualViewport && window.visualViewport.scale > 1.05) return;
      const t = e.changedTouches?.[0];
      if (!t) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      const dt = Date.now() - start.time;
      if (Math.abs(dx) >= 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 650) {
        navigateViewer(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
    card.addEventListener('touchcancel', () => { swipeStart = null; }, { passive: true });
  })();

  document.getElementById('result-overlay-canvas')?.addEventListener('click', handleCanvasManualEdit);

  // Debug Grid
  document.getElementById('btn-toggle-debug-grid')?.addEventListener('click', () => {
    debugGridEnabled = !debugGridEnabled;
    document.getElementById('debug-grid-panel').classList.toggle('hidden', !debugGridEnabled);
    document.getElementById('btn-toggle-debug-grid').textContent = debugGridEnabled ? 'Tắt lưới căn chỉnh' : 'Bật lưới căn chỉnh';
    if (debugGridEnabled) loadDraftCalibrationForActiveExam();
    if (activeResultId) openResultInViewer(activeResultId);
  });

  document.getElementById('debug-section-select')?.addEventListener('change', () => {
    syncDebugSlidersFromDraft();
    if (activeResultId) openResultInViewer(activeResultId);
  });

  ['offsetX', 'offsetY', 'scaleX', 'scaleY'].forEach((prop) => {
    document.getElementById(`slider-${prop}`)?.addEventListener('input', (e) => {
      const sec = document.getElementById('debug-section-select').value;
      const val = parseFloat(e.target.value);
      draftCalibration[sec] = { ...DEFAULT_SECTION_CALIBRATION, ...(draftCalibration[sec] || {}), [prop]: val };
      document.getElementById(`val-${prop}`).textContent = val.toFixed(3);
      if (activeResultId) openResultInViewer(activeResultId);
    });
  });

  document.getElementById('btn-debug-save')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    saveTemplateCalibration(exam.templateId, draftCalibration);
    showToast('Đã lưu tọa độ căn chỉnh cho mẫu phiếu này.');
  });

  document.getElementById('btn-debug-reset')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    resetTemplateCalibration(exam.templateId);
    draftCalibration = {};
    syncDebugSlidersFromDraft();
    if (activeResultId) openResultInViewer(activeResultId);
    showToast('Đã đặt lại tọa độ về mặc định.');
  });

  document.getElementById('btn-debug-regrade')?.addEventListener('click', async () => {
    const exam = getActiveExam();
    if (!exam || !activeResultId) return;
    const record = (exam.results || []).find((r) => r.id === activeResultId);
    const dataUrl = await getSheetImage(activeResultId);
    if (!record || !dataUrl) return showToast('Không tìm thấy ảnh phiếu gốc trong bộ nhớ thiết bị để chấm lại.');

    const tpl = getTemplate(exam.templateId);
    const extracted = await reprocessWarpedImage(dataUrl, tpl, draftCalibration);
    record.sbd = extracted.sbd;
    record.examCode = extracted.examCode;
    record.answers = extracted.answers;
    record.part3Cols = extracted.part3Cols;
    record.doubleFlags = extracted.doubleFlags;
    record.doubleBubbleIds = extracted.doubleBubbleIds || [];
    record.questionStatuses = extracted.questionStatuses;
    record.issues = extracted.issues || [];

    refreshAllDuplicateWarnings(exam);
    saveState();
    renderScoresDashboard();
    await openResultInViewer(record.id);
    showToast(`Đã chấm lại theo tọa độ mới: ${record.totalScore}/${record.maxScore} điểm.`);
  });

  document.getElementById('grade-code-select')?.addEventListener('change', (e) => {
    const exam = getActiveExam();
    if (!exam) return;
    exam.gradingCode = e.target.value;
    saveState();
    showToast(exam.gradingCode ? `Các bài chấm tiếp theo dùng mã đề ${exam.gradingCode}` : 'Đã bỏ chọn mã đề');
  });

  for (const id of ['toggle-read-wrong', 'toggle-read-key']) {
    const box = document.getElementById(id);
    if (!box) continue;
    try { box.checked = localStorage.getItem(`omr_${id}`) === '1'; } catch {}
    box.addEventListener('change', () => {
      try { localStorage.setItem(`omr_${id}`, box.checked ? '1' : '0'); } catch {}
    });
  }
  document.getElementById('btn-read-wrong')?.addEventListener('click', () => {
    const record = getActiveExam()?.results?.find((r) => r.id === activeResultId);
    if (!record) return showToast('Hãy mở một bài đã chấm trước.');
    readWrongAnswers(record);
  });
  document.getElementById('btn-read-stop')?.addEventListener('click', stopVietnameseSpeech);
  renderSpeechRateUI();
  document.getElementById('btn-read-rate-down')?.addEventListener('click', () => {
    setSpeechRate(getSpeechRate() - SPEECH_RATE_STEP);
  });
  document.getElementById('btn-read-rate-up')?.addEventListener('click', () => {
    setSpeechRate(getSpeechRate() + SPEECH_RATE_STEP);
  });
  document.getElementById('btn-read-rate-reset')?.addEventListener('click', () => {
    setSpeechRate(1);
    showToast('Đã đặt tốc độ đọc về mặc định 1.0x');
  });
  document.getElementById('btn-read-rate-test')?.addEventListener('click', () => {
    sayVietnamese([
      { text: 'Phần một.', pauseAfter: 420 },
      { text: 'Câu 3, A.', pauseAfter: 700 },
      { text: 'Câu 7, C.', pauseAfter: 700 },
      { text: 'Điểm phần một, 3 phẩy 5.', pauseAfter: 600 },
      { text: 'Điểm phần hai, 2 phẩy 5.', pauseAfter: 700 },
      { text: 'Tổng điểm, 6 điểm.', pauseAfter: 0 }
    ]);
  });
  populateSpeechVoiceSelect();
  if ('speechSynthesis' in window) {
    window.speechSynthesis.addEventListener?.('voiceschanged', populateSpeechVoiceSelect);
  }
  document.getElementById('select-read-voice')?.addEventListener('change', (e) => {
    const uri = e.target.value;
    setSavedSpeechVoiceURI(uri);
    const chosenText = e.target.selectedOptions?.[0]?.textContent || 'Mặc định (Tiếng Việt chuẩn)';
    showToast(`Đã chọn giọng đọc: ${chosenText}`);
    sayVietnamese([{ text: 'Xin chào, đây là giọng đọc chấm bài.', pauseAfter: 0 }]);
  });
  for (const id of ['toggle-voice-score', 'toggle-auto-capture', 'toggle-auto-torch']) {
    const box = document.getElementById(id);
    if (!box) continue;
    try {
      const saved = localStorage.getItem(`omr_${id}`);
      if (saved === '0' || saved === '1') box.checked = saved === '1';
    } catch {}
    box.addEventListener('change', () => {
      try { localStorage.setItem(`omr_${id}`, box.checked ? '1' : '0'); } catch {}
    });
  }

  // Thanh chọn / thêm lớp đang chấm ở Tab 2
  document.getElementById('grade-class-select')?.addEventListener('change', (e) => {
    const exam = getActiveExam();
    if (!exam) return;
    exam.activeClass = e.target.value.trim();
    saveState();
    renderGradeClassBar(exam);
    showToast(exam.activeClass ? `Đang chấm cho lớp ${exam.activeClass}` : 'Đã chuyển sang chế độ chấm chung (không phân lớp)');
  });
  document.getElementById('btn-add-grade-class')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const raw = prompt('Nhập tên lớp mới (VD: 10A1, 10A6):', '');
    if (raw == null) return;
    const cls = raw.trim();
    if (!cls) return;
    exam.classes = exam.classes || [];
    if (!exam.classes.some((c) => normClassKey(c) === normClassKey(cls))) {
      exam.classes.push(cls);
    }
    exam.activeClass = cls;
    saveState();
    renderGradeClassBar(exam);
    showToast(`Đã thêm và chuyển sang lớp ${cls}.`);
  });

  document.getElementById('btn-delete-grade-class')?.addEventListener('click', () => {
    const exam = getActiveExam();
    const cls = document.getElementById('grade-class-select')?.value;
    if (exam && cls) deleteGradeClass(exam, cls);
  });

  // Lọc lớp và bấm dòng so sánh ở Tab 4
  document.getElementById('scores-class-filter')?.addEventListener('change', (e) => {
    activeScoreClassFilter = e.target.value || '__all__';
    renderScoresDashboard();
  });
  document.getElementById('class-comparison-body')?.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-pick-class]');
    if (!row) return;
    activeScoreClassFilter = row.dataset.pickClass || '__all__';
    renderScoresDashboard();
  });

  const handleManualHeaderEdit = async (e) => {
    if (isSwitchingViewer) return;
    const exam = getActiveExam();
    if (!exam || !activeResultId) return;
    const record = (exam.results || []).find((r) => r.id === activeResultId);
    if (!record) return;
    const sourceId = e?.target?.id || '';
    const prevSbd = String(record.sbd || '').trim();
    const prevCls = String(record.className || '').trim();
    const nextSbd = document.getElementById('viewer-edit-sbd').value.trim();
    const nextCls = (document.getElementById('viewer-edit-class')?.value || '').trim();
    record.sbd = nextSbd;
    record.examCode = document.getElementById('viewer-edit-code').value.trim();
    record.className = nextCls;
    if (nextCls) {
      exam.classes = exam.classes || [];
      if (!exam.classes.some((c) => normClassKey(c) === normClassKey(nextCls))) {
        exam.classes.push(nextCls);
      }
    }
    const sbdOrClassChanged = sourceId === 'viewer-edit-sbd' || sourceId === 'viewer-edit-class' || nextSbd !== prevSbd || nextCls !== prevCls;
    if (sbdOrClassChanged) {
      delete record.manualStudentName;
      if (Array.isArray(record.confirmedWarnings)) {
        record.confirmedWarnings = record.confirmedWarnings.filter((w) => !w.startsWith('Trùng số báo danh:'));
      }
    } else if (sourceId === 'viewer-edit-name') {
      const newName = (document.getElementById('viewer-edit-name')?.value || '').trim();
      const autoInfo = findStudentInfo(exam, record.sbd, record.className);
      const autoBlankNames = ['Chưa rõ tên', 'Ngoài danh sách', 'Ngoài danh sách lớp'];
      if (newName && newName !== autoInfo.name && !autoBlankNames.includes(newName)) {
        record.manualStudentName = newName;
      } else {
        delete record.manualStudentName;
      }
    }
    const rawEssayStr = (document.getElementById('viewer-edit-essay')?.value || '').trim().replace(',', '.');
    if (rawEssayStr === '') {
      record.essayScore = null;
    } else {
      const parsedEssay = Number(rawEssayStr);
      if (Number.isFinite(parsedEssay) && parsedEssay >= 0) {
        record.essayScore = Math.round(parsedEssay * 100) / 100;
      }
    }
    refreshAllDuplicateWarnings(exam);
    saveState();
    renderGradeClassBar(exam);
    renderScoresDashboard();
    await openResultInViewer(record.id);
  };
  const sbdEditInput = document.getElementById('viewer-edit-sbd');
  sbdEditInput?.addEventListener('change', handleManualHeaderEdit);
  sbdEditInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleManualHeaderEdit(e);
    }
  });
  document.getElementById('viewer-edit-code')?.addEventListener('change', handleManualHeaderEdit);
  document.getElementById('viewer-edit-class')?.addEventListener('change', handleManualHeaderEdit);
  document.getElementById('viewer-edit-name')?.addEventListener('change', handleManualHeaderEdit);
  document.getElementById('viewer-edit-essay')?.addEventListener('change', handleManualHeaderEdit);
  document.getElementById('viewer-quick-student')?.addEventListener('change', async (e) => {
    const raw = e.target.value;
    if (!raw) return;
    const exam = getActiveExam();
    if (!exam || !activeResultId) return;
    const record = (exam.results || []).find((r) => r.id === activeResultId);
    if (!record) return;
    try {
      const st = JSON.parse(raw);
      record.sbd = String(st.sbd || '').trim();
      if (st.className) record.className = String(st.className).trim();
      delete record.manualStudentName;
      refreshAllDuplicateWarnings(exam);
      saveState();
      renderGradeClassBar(exam);
      renderScoresDashboard();
      await openResultInViewer(record.id);
      showToast(`Đã gán: SBD ${record.sbd} — ${st.name}`);
    } catch {}
  });

  document.getElementById('btn-delete-active-result')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam || !activeResultId) return;
    if (!confirm('Xóa bài chấm này khỏi bảng điểm?')) return;
    const deletedId = activeResultId;
    exam.results = (exam.results || []).filter((r) => r.id !== deletedId);
    deleteSheetImage(deletedId);
    activeResultId = null;
    stopVietnameseSpeech();
    refreshAllDuplicateWarnings(exam);
    saveState();
    document.getElementById('graded-viewer-card').classList.add('hidden');
    renderReviewQueue();
    renderScoresDashboard();
    resumeCameraAfterViewerClosed([deletedId]);
    showToast('Đã xóa bài chấm — camera đã sẵn sàng quét tiếp.');
  });

  // Tab 3: Template Builder (v2.4.0 Export/Import + Multi-page PDF + Auto-Detect + 4-Corner Flatten)
  let loadedBuilderPdf = null;
  let builderRawSourceImg = null;

  const setBuilderCornerButtons = (active) => {
    document.getElementById('btn-builder-start-corners')?.classList.toggle('hidden', active);
    document.getElementById('btn-builder-apply-corners')?.classList.toggle('hidden', !active);
    document.getElementById('btn-builder-cancel-corners')?.classList.toggle('hidden', !active);
  };

  const checkAndShowFiducialWarning = (imgEl) => {
    const warnBox = document.getElementById('builder-fiducial-warning');
    if (!warnBox || !imgEl) return true;
    const sw = imgEl.naturalWidth || imgEl.width || 1000;
    const sh = imgEl.naturalHeight || imgEl.height || 1414;
    const c = document.createElement('canvas');
    const scale = Math.min(1, 1000 / Math.max(sw, 1));
    c.width = Math.max(200, Math.round(sw * scale));
    c.height = Math.max(200, Math.round(sh * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(imgEl, 0, 0, c.width, c.height);
    const partial = detectFiducialCornersPartial(ctx.getImageData(0, 0, c.width, c.height));
    const has4 = Boolean(partial && partial.foundCount >= 4);
    warnBox.classList.toggle('hidden', has4);
    return has4;
  };

  const getCurrentBuilderTemplate = () => {
    initTemplateBuilderOnce();
    if (templateBuilder.regions.length === 0) return null;
    return templateBuilder.buildTemplateJSON({
      id: document.getElementById('builder-tpl-id').value.trim(),
      name: document.getElementById('builder-tpl-name').value.trim(),
      paperSize: document.getElementById('builder-tpl-paper').value
    });
  };

  document.getElementById('btn-close-word-guide')?.addEventListener('click', () => {
    document.getElementById('builder-word-guide-banner')?.classList.add('hidden');
  });

  document.getElementById('builder-bg-upload')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    initTemplateBuilderOnce();
    document.getElementById('builder-word-guide-banner')?.classList.add('hidden');
    document.getElementById('builder-pdf-page-bar')?.classList.add('hidden');
    loadedBuilderPdf = null;

    try {
      // 1) File Word (.doc/.docx) -> hướng dẫn xuất PDF, không dựng lại bố cục Word
      if (isWordDocumentFile(file)) {
        document.getElementById('builder-word-guide-banner')?.classList.remove('hidden');
        showToast('Vui lòng mở tệp Word, lưu sang PDF (File → Save As → PDF) rồi tải tệp PDF lên đây.');
        e.target.value = '';
        return;
      }

      // 2) File JSON -> nạp thẳng vào ứng dụng & trình thiết kế
      if (isJsonFile(file)) {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const saved = saveCustomTemplate(parsed);
        populateTemplateSelects();
        templateBuilder.loadFromTemplateJSON(saved);
        document.getElementById('builder-tpl-name').value = saved.name || '';
        document.getElementById('builder-tpl-id').value = saved.id || '';
        document.getElementById('builder-tpl-paper').value = saved.paperSize || 'A4';
        showToast(`Đã nạp mẫu phiếu "${saved.name}" vào trình thiết kế.`);
        e.target.value = '';
        return;
      }

      // 3) File PDF (1 hoặc nhiều trang) bằng pdf.js offline
      if (isPdfFile(file)) {
        showToast('Đang đọc tệp PDF...');
        loadedBuilderPdf = await loadPdfForTemplateImport(file);
        const { img, canvas } = await loadedBuilderPdf.renderPageToImage(1);
        builderRawSourceImg = img;
        templateBuilder.setBackgroundImage(img, canvas);
        setBuilderCornerButtons(false);
        const has4 = checkAndShowFiducialWarning(img);

        if (loadedBuilderPdf.numPages > 1) {
          const bar = document.getElementById('builder-pdf-page-bar');
          const info = document.getElementById('builder-pdf-page-info');
          const sel = document.getElementById('builder-pdf-page-select');
          if (bar && info && sel) {
            info.textContent = `PDF có ${loadedBuilderPdf.numPages} trang (đang xem trang 1)`;
            sel.innerHTML = Array.from({ length: loadedBuilderPdf.numPages }, (_, i) => `<option value="${i + 1}">Trang ${i + 1}</option>`).join('');
            bar.classList.remove('hidden');
          }
        }
        showToast(has4 ? 'Đã nạp trang 1 PDF (đủ 4 ô định vị góc). Bấm "Nhận diện tự động" để dò các ô tô.' : 'Đã nạp trang 1 PDF (chưa thấy đủ 4 ô định vị góc — nên tải bản có bổ sung 4 ô định vị để in).');
        e.target.value = '';
        return;
      }

      // 4) Ảnh PNG/JPG
      const imgEl = await loadImageElementFromFile(file);
      builderRawSourceImg = imgEl;
      templateBuilder.setBackgroundImage(imgEl);
      setBuilderCornerButtons(false);
      const has4 = checkAndShowFiducialWarning(imgEl);
      showToast(has4 ? 'Đã tải ảnh mẫu phiếu (đủ 4 ô định vị góc). Bấm "Nhận diện tự động" để dò các ô tô.' : 'Đã tải ảnh mẫu phiếu (chưa thấy đủ 4 ô định vị góc — nên bổ sung 4 ô định vị trước khi in).');
    } catch (err) {
      console.error(err);
      showToast(`Lỗi nhập mẫu phiếu: ${err.message}`);
    }
    e.target.value = '';
  });

  document.getElementById('btn-builder-pdf-load-page')?.addEventListener('click', async () => {
    if (!loadedBuilderPdf) return;
    const pageNum = parseInt(document.getElementById('builder-pdf-page-select')?.value || '1', 10);
    try {
      const { img, canvas } = await loadedBuilderPdf.renderPageToImage(pageNum);
      builderRawSourceImg = img;
      templateBuilder.setBackgroundImage(img, canvas);
      setBuilderCornerButtons(false);
      checkAndShowFiducialWarning(img);
      const info = document.getElementById('builder-pdf-page-info');
      if (info) info.textContent = `PDF có ${loadedBuilderPdf.numPages} trang (đang xem trang ${pageNum})`;
      showToast(`Đã nạp trang ${pageNum}/${loadedBuilderPdf.numPages} của file PDF.`);
    } catch (err) {
      showToast(`Không thể nạp trang PDF: ${err.message}`);
    }
  });

  document.getElementById('builder-load-existing')?.addEventListener('change', (e) => {
    const id = e.target.value;
    if (!id) return;
    initTemplateBuilderOnce();
    const tpl = getTemplate(id);
    if (!tpl) return;
    templateBuilder.loadFromTemplateJSON(tpl);
    document.getElementById('builder-tpl-name').value = `${tpl.name} (Bản sao)`;
    document.getElementById('builder-tpl-id').value = `${tpl.id}_copy`;
    document.getElementById('builder-tpl-paper').value = tpl.paperSize || 'A4';
    showToast(`Đã nạp mẫu "${tpl.name}" vào trình thiết kế.`);
    e.target.value = '';
  });

  document.getElementById('btn-stamp-fiducial-pdf')?.addEventListener('click', () => {
    const src = templateBuilder?.bgImage || builderRawSourceImg;
    if (!src) return showToast('Chưa có ảnh mẫu phiếu để đóng dấu định vị.');
    try {
      exportStampedFiducialPDF(src, document.getElementById('builder-tpl-name')?.value || 'mau-phieu');
      showToast('Đã xuất PDF A4 có bổ sung 4 ô vuông đen định vị góc!');
    } catch (err) {
      showToast(`Lỗi xuất PDF định vị: ${err.message}`);
    }
  });

  document.getElementById('btn-stamp-fiducial-png')?.addEventListener('click', async () => {
    const src = templateBuilder?.bgImage || builderRawSourceImg;
    if (!src) return showToast('Chưa có ảnh mẫu phiếu để đóng dấu định vị.');
    try {
      await exportStampedFiducialPNG(src, document.getElementById('builder-tpl-name')?.value || 'mau-phieu');
      showToast('Đã xuất ảnh PNG có bổ sung 4 ô vuông đen định vị góc!');
    } catch (err) {
      showToast(`Lỗi xuất PNG định vị: ${err.message}`);
    }
  });

  document.getElementById('btn-builder-start-corners')?.addEventListener('click', () => {
    initTemplateBuilderOnce();
    if (!templateBuilder.bgImage && !builderRawSourceImg) {
      return showToast('Hãy tải ảnh hoặc PDF mẫu phiếu trước khi căn 4 góc.');
    }
    templateBuilder.startCornerFlattenMode(builderRawSourceImg || templateBuilder.bgImage);
    setBuilderCornerButtons(true);
    showToast('Kéo 4 nút tròn (1-2-3-4) vào 4 góc tờ phiếu rồi bấm "Áp dụng căn phẳng".');
  });

  document.getElementById('btn-builder-cancel-corners')?.addEventListener('click', () => {
    templateBuilder?.cancelCornerFlattenMode();
    setBuilderCornerButtons(false);
  });

  document.getElementById('btn-builder-apply-corners')?.addEventListener('click', async () => {
    if (!templateBuilder) return;
    const res = await templateBuilder.applyCornerFlatten();
    setBuilderCornerButtons(false);
    if (res) {
      checkAndShowFiducialWarning(res.img);
      showToast('Đã căn phẳng mẫu phiếu. Bạn có thể bấm "Nhận diện tự động" hoặc tự thêm khung vùng.');
    } else {
      showToast('Không thể căn phẳng mẫu phiếu. Vui lòng kéo lại 4 nút tròn cho đúng 4 góc và không bị chéo nhau.');
    }
  });

  document.getElementById('btn-builder-autodetect')?.addEventListener('click', async () => {
    initTemplateBuilderOnce();
    const src = templateBuilder.bgImage || builderRawSourceImg;
    if (!src) return showToast('Vui lòng tải ảnh hoặc tệp PDF mẫu phiếu lên trước khi chạy Nhận diện tự động.');

    try {
      const sw = src.naturalWidth || src.width || 1000;
      const sh = src.naturalHeight || src.height || 1414;
      const c = document.createElement('canvas');
      const maxDim = 1414;
      const scale = Math.min(1, maxDim / Math.max(sw, sh));
      c.width = Math.round(sw * scale);
      c.height = Math.round(sh * scale);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(src, 0, 0, c.width, c.height);
      const srcData = ctx.getImageData(0, 0, c.width, c.height);

      const det = autoDetectTemplateFromImageData(srcData);
      if (det.needsManualCorners) {
        templateBuilder.startCornerFlattenMode(src);
        setBuilderCornerButtons(true);
        document.getElementById('builder-fiducial-warning')?.classList.remove('hidden');
        showToast('Chưa tự nhận diện được 4 góc hay mép giấy. Vui lòng kéo 4 nút tròn vào 4 góc tờ phiếu rồi bấm "Áp dụng căn phẳng".');
        return;
      }

      // Cập nhật ảnh nền đã căn phẳng nếu engine vừa căn phẳng theo 4 góc / mép giấy
      if (det.flattenedImageData) {
        const fc = document.createElement('canvas');
        fc.width = det.flattenedImageData.width;
        fc.height = det.flattenedImageData.height;
        fc.getContext('2d').putImageData(new ImageData(det.flattenedImageData.data, fc.width, fc.height), 0, 0);
        const flatUrl = fc.toDataURL('image/png');
        const flatImg = await loadImageElementFromDataUrl(flatUrl);
        templateBuilder.setBackgroundImage(flatImg, fc);
      }

      document.getElementById('builder-fiducial-warning')?.classList.toggle('hidden', det.hasFiducials);
      templateBuilder.loadRegions(det.regions);

      const uncertainCount = det.regions.filter((r) => r.uncertain).length;
      const msg = `Nhận diện tự động hoàn tất: ${det.bubbles.length} ô trong ${det.regions.length} vùng` +
        (uncertainCount > 0 ? ` (${uncertainCount} vùng màu vàng cần kiểm tra lại)` : ' (khớp rõ ràng)');
      showToast(msg);
    } catch (err) {
      console.error(err);
      showToast(`Không thể nhận diện tự động: ${err.message}`);
    }
  });

  document.querySelectorAll('[data-builder-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      initTemplateBuilderOnce();
      const mode = btn.dataset.builderMode;
      templateBuilder.setInteractionMode(mode);
      document.querySelectorAll('.builder-mode-btn').forEach((b) => {
        const active = b.dataset.builderMode === mode;
        b.classList.toggle('bg-brand-700', active);
        b.classList.toggle('text-white', active);
        b.classList.toggle('font-bold', active);
        b.classList.toggle('text-slate-600', !active);
      });
      if (mode === 'add_bubble') showToast('Chế độ Thêm ô: bấm trực tiếp lên ảnh phiếu để thêm ô vào vùng đang chọn.');
      else if (mode === 'delete_bubble') showToast('Chế độ Xóa ô: bấm trực tiếp vào ô tròn muốn xóa.');
    });
  });

  document.getElementById('btn-builder-export-pdf')?.addEventListener('click', () => {
    const tplJson = getCurrentBuilderTemplate();
    if (!tplJson) return showToast('Chưa có vùng nào để xuất PDF A4.');
    try {
      exportTemplateToPDF(tplJson);
      showToast(`Đã xuất PDF A4 đúng tỉ lệ: ${tplJson.name}.pdf`);
    } catch (err) {
      showToast(`Lỗi xuất PDF: ${err.message}`);
    }
  });

  document.getElementById('btn-builder-export-docx')?.addEventListener('click', async () => {
    const tplJson = getCurrentBuilderTemplate();
    if (!tplJson) return showToast('Chưa có vùng nào để xuất Word (.docx).');
    try {
      await exportTemplateToDOCX(tplJson);
      showToast(`Đã xuất file Word (.docx): ${tplJson.name}.docx`);
    } catch (err) {
      showToast(`Lỗi xuất Word: ${err.message}`);
    }
  });

  document.getElementById('btn-builder-export-png')?.addEventListener('click', async () => {
    const tplJson = getCurrentBuilderTemplate();
    if (!tplJson) return showToast('Chưa có vùng nào để xuất ảnh PNG.');
    try {
      await exportTemplateToPNG(tplJson);
      showToast(`Đã xuất ảnh PNG: ${tplJson.name}.png`);
    } catch (err) {
      showToast(`Lỗi xuất PNG: ${err.message}`);
    }
  });

  // Xuất trực tiếp từ Thư viện mẫu đã lưu
  attachSheetInfoForm(document.getElementById('preview-template-select')?.parentElement);
  attachSheetInfoForm(document.getElementById('btn-builder-export-pdf')?.parentElement);
  document.getElementById('btn-preview-export-pdf')?.addEventListener('click', () => {
    const tpl = getTemplate(document.getElementById('preview-template-select')?.value);
    if (!tpl) return;
    try { exportTemplateToPDF(tpl); showToast(`Đã xuất PDF A4: ${tpl.name}`); }
    catch (err) { showToast(`Lỗi xuất PDF: ${err.message}`); }
  });
  document.getElementById('btn-preview-export-docx')?.addEventListener('click', async () => {
    const tpl = getTemplate(document.getElementById('preview-template-select')?.value);
    if (!tpl) return;
    try { await exportTemplateToDOCX(tpl); showToast(`Đã xuất Word (.docx): ${tpl.name}`); }
    catch (err) { showToast(`Lỗi xuất Word: ${err.message}`); }
  });
  document.getElementById('btn-preview-export-png')?.addEventListener('click', async () => {
    const tpl = getTemplate(document.getElementById('preview-template-select')?.value);
    if (!tpl) return;
    try { await exportTemplateToPNG(tpl); showToast(`Đã xuất PNG: ${tpl.name}`); }
    catch (err) { showToast(`Lỗi xuất PNG: ${err.message}`); }
  });
  document.getElementById('btn-preview-export-json')?.addEventListener('click', () => {
    const tpl = getTemplate(document.getElementById('preview-template-select')?.value);
    if (!tpl) return;
    exportTemplateToJSON(tpl);
    showToast(`Đã xuất JSON: ${tpl.id}.json`);
  });

  document.querySelectorAll('[data-add-region]').forEach((btn) => {
    btn.addEventListener('click', () => {
      initTemplateBuilderOnce();
      templateBuilder.addRegion(btn.dataset.addRegion, btn.dataset.targetSec);
    });
  });

  document.getElementById('btn-builder-save')?.addEventListener('click', () => {
    initTemplateBuilderOnce();
    if (templateBuilder.regions.length === 0) return showToast('Hãy thêm ít nhất 1 khung vùng trước khi lưu.');
    const tplJson = templateBuilder.buildTemplateJSON({
      id: document.getElementById('builder-tpl-id').value.trim(),
      name: document.getElementById('builder-tpl-name').value.trim(),
      paperSize: document.getElementById('builder-tpl-paper').value
    });
    saveCustomTemplate(tplJson);
    populateTemplateSelects();
    document.getElementById('preview-template-select').value = tplJson.id;
    renderTemplatePreview();
    showToast(`Đã lưu mẫu phiếu "${tplJson.name}" vào ứng dụng!`);
  });

  document.getElementById('btn-builder-export-json')?.addEventListener('click', () => {
    initTemplateBuilderOnce();
    if (templateBuilder.regions.length === 0) return showToast('Chưa có vùng nào để xuất JSON.');
    const tplJson = templateBuilder.buildTemplateJSON({
      id: document.getElementById('builder-tpl-id').value.trim(),
      name: document.getElementById('builder-tpl-name').value.trim(),
      paperSize: document.getElementById('builder-tpl-paper').value
    });
    downloadBlob(new Blob([JSON.stringify(tplJson, null, 2)], { type: 'application/json' }), `${tplJson.id}.json`);
    showToast(`Đã xuất tệp mẫu phiếu ${tplJson.id}.json.`);
  });

  document.getElementById('builder-import-json')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const saved = saveCustomTemplate(parsed);
        populateTemplateSelects();
        document.getElementById('preview-template-select').value = saved.id;
        switchTemplateTabMode('preview');
        showToast(`Đã nhập mẫu phiếu "${saved.name}" thành công!`);
      } catch (err) {
        showToast(`Tệp JSON mẫu phiếu không hợp lệ: ${err.message}`);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  document.getElementById('btn-builder-clear')?.addEventListener('click', () => {
    if (!templateBuilder || !templateBuilder.regions.length) return;
    if (!confirm('Xóa toàn bộ các khung vùng đang thiết kế?')) return;
    templateBuilder.clearAll();
  });

  document.getElementById('preview-template-select')?.addEventListener('change', renderTemplatePreview);
  document.getElementById('btn-delete-custom-tpl')?.addEventListener('click', () => {
    const id = document.getElementById('preview-template-select').value;
    if (!confirm('Xóa mẫu phiếu tùy chỉnh này?')) return;
    if (deleteCustomTemplate(id)) {
      populateTemplateSelects();
      renderTemplatePreview();
      showToast('Đã xóa mẫu phiếu tùy chỉnh.');
    }
  });

  // Tab 4
  // v2.1.0: Manual 4-Point Crop, Zalo Report, Score Filters & Practice Key (.key.json)
  bindManualCropCanvasEvents();
  bindScoreDeleteEvents();
  document.getElementById('btn-close-manual-crop')?.addEventListener('click', closeManualCropModal);
  document.getElementById('btn-cancel-manual-crop')?.addEventListener('click', closeManualCropModal);
  document.getElementById('btn-reset-manual-crop')?.addEventListener('click', () => {
    if (!manualCropState) return;
    manualCropState.corners = [
      { x: 0.08, y: 0.06 }, { x: 0.92, y: 0.06 },
      { x: 0.92, y: 0.94 }, { x: 0.08, y: 0.94 }
    ];
    drawManualCropCanvas();
  });
  document.getElementById('btn-apply-manual-crop')?.addEventListener('click', applyManualCropAndGrade);
  document.getElementById('btn-export-practice-key')?.addEventListener('click', exportPracticeAnswerKeyFile);
  document.getElementById('input-excel-key')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) handleExcelKeyFile(file);
  });
  document.getElementById('btn-export-key-template-xlsx')?.addEventListener('click', async () => {
    const exam = getActiveExam();
    if (!exam) return;
    try {
      const name = await exportAnswerKeyTemplateXlsx(exam);
      showToast(`Đã tải file mẫu Excel: ${name}`);
    } catch (err) {
      showToast(err.message || 'Không tạo được file Excel mẫu.');
    }
  });
  document.getElementById('btn-export-key-template-docx')?.addEventListener('click', async () => {
    const exam = getActiveExam();
    if (!exam) return;
    try {
      const name = await exportAnswerKeyTemplateDocx(exam);
      showToast(`Đã tải file mẫu Word: ${name}`);
    } catch (err) {
      showToast(err.message || 'Không tạo được file Word mẫu.');
    }
  });
  document.getElementById('btn-export-key-template-csv')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const name = exportAnswerKeyTemplateCsv(exam);
    showToast(`Đã tải file mẫu CSV: ${name}`);
  });
  document.getElementById('btn-export-key-template-txt')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const name = exportAnswerKeyTemplateTxt(exam);
    showToast(`Đã tải file mẫu TXT: ${name}`);
  });
  document.getElementById('input-import-practice-key')?.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleImportPracticeKeyFile(file);
    e.target.value = '';
  });
  document.getElementById('btn-copy-zalo-report')?.addEventListener('click', copyZaloQuickReport);
  document.querySelectorAll('.score-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeScoreFilter = btn.dataset.scoreFilter || 'all';
      renderScoresDashboard();
    });
  });
  document.getElementById('scores-search-input')?.addEventListener('input', (e) => {
    activeScoreSearch = e.target.value || '';
    renderScoresDashboard();
  });
  document.getElementById('scores-sort-select')?.addEventListener('change', (e) => {
    activeScoreSort = e.target.value || 'default';
    renderScoresDashboard();
  });
  document.getElementById('btn-review-errors')?.addEventListener('click', () => {
    const exam = getActiveExam();
    if (!exam) return;
    const errList = sortScoreRecords(
      getClassFilteredResults(exam).filter(isRecordNeedsReview),
      activeScoreSort
    );
    if (errList.length === 0) {
      return showToast('Không có bài nào cần kiểm tra.');
    }
    openResultFromScores(errList[0].id, {
      reviewMode: true,
      navIds: errList.map((r) => r.id)
    });
  });
  document.getElementById('btn-export-xlsx')?.addEventListener('click', exportScoresToExcelXlsx);
  document.getElementById('btn-export-stats-xlsx')?.addEventListener('click', exportStatsToExcelXlsx);
  document.getElementById('btn-export-csv')?.addEventListener('click', exportScoresToCSV);
  document.getElementById('btn-export-txt')?.addEventListener('click', exportScoresToTxt);
  document.getElementById('btn-export-pdf')?.addEventListener('click', exportGradedSheetsPdf);
  document.getElementById('btn-export-zip')?.addEventListener('click', exportGradedImagesZip);

  window.addEventListener('online', updateNetworkBadge);
  window.addEventListener('offline', updateNetworkBadge);
}


function syncVersionBadges() {
  document.querySelectorAll('[data-app-version-badge]').forEach((el) => {
    el.textContent = APP_VERSION_LABEL;
  });
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('_reload')) {
      url.searchParams.delete('_reload');
      window.history.replaceState({}, '', url.toString());
    }
  } catch {}
}

async function forceClearCacheAndHardReload() {
  showToast(`Đang xóa bộ nhớ đệm cũ (${APP_VERSION}) và tải lại phiên bản mới nhất...`);
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister()));
    }
  } catch (err) {
    console.warn('Lỗi khi dọn cache Service Worker:', err);
  }

  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('_reload', String(Date.now()));
  window.location.replace(nextUrl.toString());
}


function openOnboardingModal() {
  const modal = document.getElementById('onboarding-modal');
  if (modal) modal.classList.remove('hidden');
}

function closeOnboardingModal(markDone = false) {
  if (markDone) {
    try {
      localStorage.setItem(ONBOARDING_DONE_KEY, 'true');
    } catch {}
  }
  const modal = document.getElementById('onboarding-modal');
  if (modal) modal.classList.add('hidden');
}

function maybeShowOnboardingOnFirstVisit() {
  try {
    if (localStorage.getItem(ONBOARDING_DONE_KEY) !== 'true') {
      openOnboardingModal();
    }
  } catch {
    // Bỏ qua nếu trình duyệt chặn localStorage
  }
}

// ============================================================================
// CỠ CHỮ & PHÔNG CHỮ (lưu riêng trên từng máy)
// ============================================================================
const DISPLAY_KEY = 'omr_display_prefs_v1';

function initDisplaySettings() {
  const panel = document.getElementById('display-panel');
  const opener = document.getElementById('btn-display-settings');
  if (!panel || !opener) return;
  const sizeInput = document.getElementById('input-display-size');
  const sizeValueEl = document.getElementById('display-size-value');
  const sizeResetBtn = document.getElementById('btn-display-size-reset');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  const darkMql = window.matchMedia?.('(prefers-color-scheme: dark)');

  const prefs = { size: '100', font: 'default', theme: 'system' };
  try {
    const saved = JSON.parse(localStorage.getItem(DISPLAY_KEY) || '{}');
    if (saved && typeof saved === 'object') {
      if (saved.size != null && Number.isFinite(Number(saved.size))) {
        const clamped = Math.max(90, Math.min(125, Number(saved.size)));
        prefs.size = String(clamped);
      }
      if (saved.font) prefs.font = saved.font;
      if (saved.theme === 'light' || saved.theme === 'dark' || saved.theme === 'system') {
        prefs.theme = saved.theme;
      }
    }
  } catch { /* dùng mặc định */ }

  const savePrefs = () => {
    try { localStorage.setItem(DISPLAY_KEY, JSON.stringify(prefs)); } catch { /* đầy bộ nhớ: chỉ áp dụng lần này */ }
  };

  const resolveTheme = () => {
    if (prefs.theme === 'dark') return 'dark';
    if (prefs.theme === 'light') return 'light';
    return darkMql?.matches ? 'dark' : 'light';
  };

  const apply = () => {
    const numSize = Math.max(90, Math.min(125, Number(prefs.size) || 100));
    document.documentElement.style.fontSize = `${numSize}%`;
    document.documentElement.dataset.font = prefs.font;
    const resolvedTheme = resolveTheme();
    document.documentElement.dataset.theme = resolvedTheme;
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', resolvedTheme === 'dark' ? '#0f172a' : '#0f766e');
    }
    if (sizeInput) sizeInput.value = String(Math.round(numSize / 5) * 5);
    if (sizeValueEl) sizeValueEl.textContent = `${Number.isInteger(numSize) ? numSize : numSize}%`;
    if (sizeResetBtn) sizeResetBtn.disabled = numSize === 100;
    panel.querySelectorAll('[data-themechoice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themechoice === prefs.theme)));
    panel.querySelectorAll('[data-fontchoice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fontchoice === prefs.font)));
  };

  const toggle = (open) => {
    panel.hidden = !open;
    opener.setAttribute('aria-expanded', String(open));
  };

  opener.addEventListener('click', () => toggle(panel.hidden));
  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.id === 'btn-display-size-reset') {
      prefs.size = '100';
      apply();
      savePrefs();
      return;
    }
    if (btn.dataset.themechoice) prefs.theme = btn.dataset.themechoice;
    if (btn.dataset.fontchoice) prefs.font = btn.dataset.fontchoice;
    apply();
    savePrefs();
  });

  if (sizeInput) {
    const onSlider = () => {
      prefs.size = String(Math.max(90, Math.min(125, Number(sizeInput.value) || 100)));
      apply();
      savePrefs();
    };
    sizeInput.addEventListener('input', onSlider);
    sizeInput.addEventListener('change', onSlider);
  }

  if (darkMql) {
    const onSchemeChange = () => {
      if (prefs.theme === 'system') apply();
    };
    if (darkMql.addEventListener) darkMql.addEventListener('change', onSchemeChange);
    else if (darkMql.addListener) darkMql.addListener(onSchemeChange);
  }

  document.addEventListener('click', (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !opener.contains(e.target)) toggle(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggle(false); });
  apply();
}

function bootApp() {
  initDisplaySettings();
  // 1. Gắn sự kiện nút bấm ngay lập tức, không chờ OpenCV
  try {
    syncVersionBadges();
    document.querySelectorAll('[data-app-version-badge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        forceClearCacheAndHardReload();
      });
    });
  } catch (err) {
    console.error('Lỗi đồng bộ badge phiên bản:', err);
  }

  try {
    bindEvents();
    bindActionMenus();
  } catch (err) {
    console.error('Lỗi gắn sự kiện giao diện:', err);
  }

  try {
    populateTemplateSelects();
    renderAll();
    updateNetworkBadge();
  } catch (err) {
    console.error('Lỗi hiển thị giao diện ban đầu:', err);
  }

  try {
    maybeShowOnboardingOnFirstVisit();
  } catch (err) {
    console.warn('Lỗi mở hướng dẫn nhanh:', err);
  }

  try {
    registerServiceWorker();
  } catch (err) {
    console.warn('Lỗi đăng ký Service Worker:', err);
  }

  // Lõi Pure JS Canvas 2D sẵn sàng tức thì, không cần tải OpenCV.js nặng
}


function bindActionMenus() {
  document.querySelectorAll('details.action-menu').forEach((menu) => {
    menu.addEventListener('toggle', () => {
      const panel = menu.querySelector('.action-menu-panel');
      if (!menu.open) {
        if (panel) { panel.style.left = ''; panel.style.right = ''; }
        return;
      }
      document.querySelectorAll('details.action-menu[open]').forEach((other) => {
        if (other !== menu) other.open = false;
      });
      if (panel) {
        panel.style.left = '0';
        panel.style.right = 'auto';
        const r = panel.getBoundingClientRect();
        if (r.right > window.innerWidth - 8) {
          panel.style.left = 'auto';
          panel.style.right = '0';
        }
      }
    });
  });
  document.addEventListener('click', (e) => {
    const clickedItem = e.target.closest?.('.action-menu-item');
    if (clickedItem) {
      const parentMenu = clickedItem.closest('details.action-menu');
      if (parentMenu) parentMenu.open = false;
      return;
    }
    if (!e.target.closest?.('details.action-menu')) {
      document.querySelectorAll('details.action-menu[open]').forEach((m) => { m.open = false; });
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootApp, { once: true });
} else {
  bootApp();
}
