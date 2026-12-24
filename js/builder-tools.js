// Công cụ thêm cho trình vẽ mẫu phiếu: hoàn tác, phóng to, nhân bản, dịch nhỏ, chấm thử
import { generateBubbleCoordinates } from './templates.js';
import { processSheetImage } from './grade-client.js';
import { detectFiducialCornersFromImageData, processSheetImageWithManualCorners } from './omr-engine.js';

const copy = (v) => JSON.parse(JSON.stringify(v));

export function attachBuilderTools(builder) {
  const canvas = builder.canvas;
  const frame = canvas.parentElement;
  const notify = builder.onChange;
  const past = [];
  let future = [];
  let current = JSON.stringify(builder.regions);
  let timer = null;

  // ----- Hoàn tác / làm lại -----
  const commit = () => {
    clearTimeout(timer);
    const next = JSON.stringify(builder.regions);
    if (next === current) return;
    past.push(current);
    if (past.length > 60) past.shift();
    current = next;
    future = [];
    refresh();
  };
  builder.onChange = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(commit, 500); // gộp các thay đổi liên tiếp thành một bước
    notify(...args);
  };
  const travel = (from, to) => {
    commit();
    if (!from().length) return;
    to().push(current);
    current = from().pop();
    builder.regions = JSON.parse(current);
    if (!builder.regions.some((r) => r.id === builder.selectedId)) builder.selectedId = builder.regions[0]?.id || null;
    builder.render();
    notify();
    refresh();
  };

  // ----- Nhân bản và dịch vùng -----
  const move = (reg, dx, dy) => {
    dx = Math.min(Math.max(dx, -reg.x), 1 - reg.w - reg.x);
    dy = Math.min(Math.max(dy, -reg.y), 1 - reg.h - reg.y);
    reg.x += dx;
    reg.y += dy;
    reg.bubbles?.forEach((b) => { b.x += dx; b.y += dy; });
  };
  const duplicate = () => {
    const src = builder.getSelectedRegion();
    if (!src) return;
    const reg = copy(src);
    reg.id = `reg_${Date.now()}`;
    const size = (r) => Number(r.section === 'part1' ? r.rows : r.questionCount) || 1;
    if (/^part/.test(reg.section)) {
      reg.startQuestion = builder.regions.filter((r) => r.section === reg.section)
        .reduce((max, r) => Math.max(max, (Number(r.startQuestion) || 1) + size(r)), 1);
      const delta = reg.startQuestion - (Number(src.startQuestion) || 1);
      reg.bubbles?.forEach((b) => { b.question = Number(b.question) + delta; });
    }
    reg.label = `${src.label} (bản sao)`;
    reg.bubbles?.forEach((b, i) => { b.id = `${reg.id}_${i}`; });
    const fitsRight = src.x + src.w * 2 + 0.02 <= 1;
    move(reg, fitsRight ? src.w + 0.02 : 0, fitsRight ? 0 : src.h + 0.02);
    builder.regions.push(reg);
    builder.selectedId = reg.id;
    builder.render();
    builder.onChange();
  };
  const nudge = (dx, dy) => {
    const reg = builder.getSelectedRegion();
    if (!reg) return;
    move(reg, dx * 0.002, dy * 0.0015);
    builder.render();
    builder.onChange();
  };

  // ----- Phóng to -----
  let zoom = 1;
  let baseWidth = 0;
  const setZoom = (z) => {
    if (zoom === 1) baseWidth = canvas.getBoundingClientRect().width;
    zoom = Math.min(4, Math.max(1, z));
    canvas.style.width = zoom === 1 ? '' : `${baseWidth * zoom}px`;
    canvas.style.maxWidth = zoom === 1 ? '' : 'none';
    frame.style.overflow = zoom === 1 ? '' : 'auto';
    frame.style.maxHeight = zoom === 1 ? '' : '70vh';
    frame.style.justifyContent = zoom === 1 ? '' : 'flex-start';
    frame.style.alignItems = zoom === 1 ? '' : 'flex-start';
  };
  // Hai ngón: chụm để phóng, kéo để xem chỗ khác
  const fingers = new Map();
  let pinch = null;
  const spread = () => {
    const [a, b] = [...fingers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  frame.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) {
      e.stopPropagation();
      canvas.dispatchEvent(new PointerEvent('pointercancel'));
      pinch = { ...spread(), zoom };
    }
  }, true);
  frame.addEventListener('pointermove', (e) => {
    if (!fingers.has(e.pointerId)) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch) return;
    e.stopPropagation();
    if (fingers.size < 2) return;
    const now = spread();
    setZoom(pinch.zoom * (now.d / (pinch.d || 1)));
    frame.scrollLeft -= now.x - pinch.x;
    frame.scrollTop -= now.y - pinch.y;
    pinch.x = now.x;
    pinch.y = now.y;
  }, true);
  const lift = (e) => {
    fingers.delete(e.pointerId);
    if (!fingers.size) pinch = null;
  };
  window.addEventListener('pointerup', lift);
  window.addEventListener('pointercancel', (e) => { if (e.pointerId) lift(e); });

  // ----- Chấm thử -----
  const result = document.createElement('div');
  result.className = 'hidden rounded-xl border border-slate-200 bg-white p-3 space-y-2 text-xs';
  const note = document.createElement('p');
  note.className = 'font-semibold text-slate-800';
  note.setAttribute('role', 'status');
  const preview = document.createElement('canvas');
  preview.className = 'w-full max-w-md mx-auto';
  result.append(note, preview);
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.hidden = true;
  const load = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
  file.addEventListener('change', async () => {
    const picked = file.files?.[0];
    file.value = '';
    if (!picked) return;
    result.classList.remove('hidden');
    preview.width = preview.height = 0;
    note.textContent = 'Đang chấm thử…';
    const url = URL.createObjectURL(picked);
    try {
      const tpl = builder.buildTemplateJSON({ id: 'thu', name: 'Chấm thử' });
      const photo = await load(url);
      let omr = await processSheetImage(photo, tpl);
      let weak = false;
      if (omr.perspectiveFallback) {
        // Mẫu còn lệch: vẫn nắn theo 4 ô góc để thấy lệch ở đâu
        const small = document.createElement('canvas');
        const k = Math.min(1, 1400 / Math.max(photo.width, photo.height));
        small.width = Math.round(photo.width * k);
        small.height = Math.round(photo.height * k);
        const sctx = small.getContext('2d');
        sctx.drawImage(photo, 0, 0, small.width, small.height);
        const corners = detectFiducialCornersFromImageData(sctx.getImageData(0, 0, small.width, small.height));
        if (!corners) {
          note.textContent = 'Chưa thấy đủ 4 ô góc. Chụp lại sao cho phiếu chiếm gần hết khung hình.';
          return;
        }
        weak = true;
        omr = await processSheetImageWithManualCorners(photo, corners.map((p) => ({ x: p.x / small.width, y: p.y / small.height })), tpl);
      }
      const img = await load(omr.warpedDataUrl);
      preview.width = img.width;
      preview.height = img.height;
      const ctx = preview.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const a = omr.answers || {};
      for (const b of generateBubbleCoordinates(tpl).bubbles) {
        const read = (b.section === 'part1' && a.part1?.[b.question] === b.value)
          || (b.section === 'part2' && a.part2?.[b.question]?.[b.subItem] === b.value);
        ctx.strokeStyle = read ? '#16a34a' : '#f59e0b';
        ctx.lineWidth = read ? 4 : 1;
        ctx.beginPath();
        ctx.arc(b.x * img.width, b.y * img.height, b.r * img.width, 0, Math.PI * 2);
        ctx.stroke();
      }
      note.textContent = `${weak ? 'Mẫu còn lệch nhiều, hãy chỉnh các vùng. ' : ''}SBD ${omr.sbd || '???'}, mã đề ${omr.examCode || '???'}. Vòng cam là vị trí theo mẫu, vòng xanh là ô phần I, II đọc được.`;
    } catch (err) {
      console.error(err);
      note.textContent = 'Chấm thử không được. Kiểm tra lại ảnh và các vùng trên mẫu.';
    } finally {
      URL.revokeObjectURL(url);
    }
  });

  // ----- Thanh công cụ -----
  const bar = document.createElement('div');
  bar.className = 'flex flex-wrap items-center gap-2';
  const button = (text, label, run) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.title = label;
    b.className = 'h-10 min-w-[2.5rem] px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 disabled:opacity-40';
    b.addEventListener('click', run);
    bar.appendChild(b);
    return b;
  };
  const undo = button('Hoàn tác', 'Hoàn tác', () => travel(() => past, () => future));
  const redo = button('Làm lại', 'Làm lại', () => travel(() => future, () => past));
  button('−', 'Thu nhỏ', () => setZoom(zoom - 0.5));
  button('+', 'Phóng to', () => setZoom(zoom + 0.5));
  button('Nhân bản', 'Nhân bản vùng đang chọn', duplicate);
  // Bấm một lần dịch một nấc, nhấn giữ thì chạy liên tục và nhanh dần
  const holdButton = (text, label, dx, dy) => {
    // click từ bàn phím có detail = 0; chạm và chuột đã xử lý ở pointerdown
    const b = button(text, label, (e) => { if (!e.detail) nudge(dx, dy); });
    let timerId = null;
    const stop = () => { clearTimeout(timerId); timerId = null; };
    b.style.touchAction = 'none';
    b.style.userSelect = 'none';
    b.style.webkitUserSelect = 'none';
    b.style.webkitTouchCallout = 'none';
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    b.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      stop();
      b.setPointerCapture?.(e.pointerId);
      nudge(dx, dy);
      let count = 0;
      const repeat = () => {
        const step = ++count > 20 ? 3 : 1;
        nudge(dx * step, dy * step);
        timerId = setTimeout(repeat, 60);
      };
      timerId = setTimeout(repeat, 350);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) b.addEventListener(type, stop);
  };
  holdButton('←', 'Dịch trái', -1, 0);
  holdButton('→', 'Dịch phải', 1, 0);
  holdButton('↑', 'Dịch lên', 0, -1);
  holdButton('↓', 'Dịch xuống', 0, 1);
  button('Chấm thử', 'Chấm thử một ảnh phiếu với mẫu đang vẽ', () => file.click());
  bar.appendChild(file);
  const grid = frame.parentElement;
  grid.before(bar, result);

  function refresh() {
    undo.disabled = !past.length;
    redo.disabled = !future.length;
  }
  refresh();
}
