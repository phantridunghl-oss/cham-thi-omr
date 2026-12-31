import { processSheetImage as processOnMainThread } from './omr-engine.js';

const STORAGE_KEYS = ['omr_custom_templates_v1', 'omr_template_calibrations_v1'];
const jobs = new Map();
let worker = null;
let workerStorage = '';
let workerBroken = typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined';
let captureCanvas = null;

async function sourceToBitmap(source) {
  // Trên Safari iOS và một số máy Android, createImageBitmap(video) dễ lỗi nên vẽ ra canvas trước
  const isVideo = typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement;
  if (!isVideo) {
    try {
      return await createImageBitmap(source);
    } catch { /* fallback vẽ qua canvas */ }
  }
  const w = source.videoWidth || source.naturalWidth || source.width;
  const h = source.videoHeight || source.naturalHeight || source.height;
  if (!w || !h) throw new Error('Không đọc được kích thước khung hình.');
  const scale = Math.min(1, 1800 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  if (!captureCanvas) captureCanvas = document.createElement('canvas');
  if (captureCanvas.width !== cw) captureCanvas.width = cw;
  if (captureCanvas.height !== ch) captureCanvas.height = ch;
  captureCanvas.getContext('2d').drawImage(source, 0, 0, cw, ch);
  return await createImageBitmap(captureCanvas);
}
let nextId = 0;
let failures = 0;

function dropWorker(reason) {
  worker?.terminate();
  worker = null;
  jobs.forEach((job) => job.reject(new Error(reason)));
  jobs.clear();
}

function getWorker(storage) {
  const key = JSON.stringify(storage);
  // Mẫu phiếu hoặc căn chỉnh đổi thì tạo luồng mới để không dùng dữ liệu cũ
  if (worker && key !== workerStorage && !jobs.size) dropWorker('Đổi mẫu phiếu');
  if (!worker) {
    worker = new Worker(new URL('./grade-worker.js', import.meta.url), { type: 'module' });
    workerStorage = key;
    worker.onmessage = ({ data }) => {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (data.error) job?.reject(new Error(data.error));
      else job?.resolve(data.omr);
    };
    worker.onerror = () => dropWorker('Luồng nền bị lỗi');
  }
  return worker;
}

function showBusy(on) {
  let el = document.getElementById('grading-busy');
  if (!el) {
    el = document.createElement('div');
    el.id = 'grading-busy';
    el.setAttribute('role', 'status');
    el.textContent = 'Đang chấm…';
    el.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 8px);transform:translateX(-50%);z-index:9999;padding:6px 16px;border-radius:999px;background:#0f766e;color:#fff;font:600 13px system-ui;pointer-events:none';
    document.body.appendChild(el);
  }
  el.hidden = !on;
}

export async function processSheetImage(source, template) {
  showBusy(true);
  try {
    if (!workerBroken) {
      try {
        const bitmap = await sourceToBitmap(source);
        const storage = STORAGE_KEYS.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v !== null);
        const target = getWorker(storage);
        const id = ++nextId;
        return await new Promise((resolve, reject) => {
          // Luồng nền treo quá 15 giây thì bỏ, chấm ở luồng chính
          const timeout = setTimeout(() => dropWorker('Luồng nền không phản hồi'), 15000);
          jobs.set(id, {
            resolve: (v) => { clearTimeout(timeout); resolve(v); },
            reject: (e) => { clearTimeout(timeout); reject(e); }
          });
          target.postMessage({ id, bitmap, template, storage }, [bitmap]);
        });
      } catch (err) {
        console.warn('Chấm ở luồng nền không được, chuyển về luồng chính:', err);
        dropWorker('Dừng luồng nền'); // lần sau tạo luồng mới
        if (++failures >= 3) workerBroken = true;
      }
    }
    await new Promise((r) => setTimeout(r, 30)); // kịp vẽ chữ "Đang chấm"
    return await processOnMainThread(source, template);
  } finally {
    showBusy(false);
  }
}
