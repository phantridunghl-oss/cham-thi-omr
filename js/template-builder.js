/**
 * js/template-builder.js (v2.4.0)
 * Trình thiết kế mẫu phiếu OMR trực quan (Template Builder):
 * - Tải ảnh / PDF / JSON mẫu phiếu bất kỳ lên làm nền
 * - Chế độ kéo 4 góc để căn phẳng mẫu tải từ mạng (Perspective Warp thuần JS)
 * - Tự nhận diện (Auto-Detect) ô tròn/oval & phân loại vùng (vùng chưa chắc tô màu vàng)
 * - Chế độ chỉnh sửa trực tiếp: Kéo/co giãn vùng, Đổi loại vùng, Thêm ô, Xóa ô trước khi lưu
 * - Sinh JSON chuẩn tương thích hoàn toàn với templates.js & omr-engine.js (kèm customBubbles chính xác)
 */

import { generateBubbleCoordinates } from './templates.js';
import { WARPED_WIDTH, WARPED_HEIGHT } from './omr-engine.js';
import { warpImageDataPerspective } from './template-autodetect.js';

export const REGION_TYPE_META = {
  vertical_digits: {
    label: 'Lưới chữ số dọc (SBD / Mã đề)',
    color: '#0284c7',
    defaultSection: 'sbd',
    defaultRows: 10,
    defaultCols: 6
  },
  mcq_grid: {
    label: 'Lưới trắc nghiệm ABCD (Phần I)',
    color: '#0f766e',
    defaultSection: 'part1',
    defaultRows: 10,
    defaultCols: 4
  },
  true_false_cluster: {
    label: 'Cụm Đúng/Sai a-d (Phần II)',
    color: '#d97706',
    defaultSection: 'part2',
    defaultRows: 4,
    defaultCols: 2
  },
  short_answer_grid: {
    label: 'Lưới Trả lời ngắn (Phần III)',
    color: '#e11d48',
    defaultSection: 'part3',
    defaultRows: 12,
    defaultCols: 4
  }
};

export const SECTION_TO_TYPE = {
  sbd: 'vertical_digits',
  examCode: 'vertical_digits',
  part1: 'mcq_grid',
  part2: 'true_false_cluster',
  part3: 'short_answer_grid'
};

export const SECTION_COLORS = {
  sbd: '#0284c7',
  examCode: '#7c3aed',
  part1: '#0f766e',
  part2: '#d97706',
  part3: '#e11d48'
};

const UNCERTAIN_COLOR = '#eab308';
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export class TemplateBuilderController {
  constructor(canvasEl, onChangeCallback = () => {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.onChange = onChangeCallback;
    this.bgImage = null;
    this.bgSourceCanvas = null;
    this.regions = [];
    this.selectedId = null;

    // Chế độ tương tác: 'region' | 'add_bubble' | 'delete_bubble' | 'corners'
    this.interactionMode = 'region';
    this.cornerModeActive = false;
    this.cornerSourceImg = null;
    this.corners = [
      { x: 0.06, y: 0.06 },
      { x: 0.94, y: 0.06 },
      { x: 0.94, y: 0.94 },
      { x: 0.06, y: 0.94 }
    ];
    this.activeCornerIdx = -1;

    this.dragState = null; // { mode: 'move'|'resize', regionId, startX, startY, orig }
    this.bindPointerEvents();
    this.render();
  }

  setBackgroundImage(imgEl, sourceCanvas = null) {
    this.bgImage = imgEl;
    this.bgSourceCanvas = sourceCanvas;
    this.cornerModeActive = false;
    if (this.interactionMode === 'corners') this.interactionMode = 'region';
    this.render();
    this.onChange();
  }

  setInteractionMode(mode) {
    if (mode !== 'corners') {
      this.cornerModeActive = false;
    }
    this.interactionMode = mode;
    if (mode === 'add_bubble') {
      this.canvas.style.cursor = 'crosshair';
    } else if (mode === 'delete_bubble') {
      this.canvas.style.cursor = 'pointer';
    } else {
      this.canvas.style.cursor = 'move';
    }
    this.render();
    this.onChange();
  }

  startCornerFlattenMode(imgEl = null) {
    const target = imgEl || this.bgImage;
    if (!target) return false;
    this.cornerSourceImg = target;
    this.cornerModeActive = true;
    this.interactionMode = 'corners';
    this.corners = [
      { x: 0.06, y: 0.05 },
      { x: 0.94, y: 0.05 },
      { x: 0.94, y: 0.95 },
      { x: 0.06, y: 0.95 }
    ];
    this.activeCornerIdx = -1;
    this.render();
    this.onChange();
    return true;
  }

  cancelCornerFlattenMode() {
    this.cornerModeActive = false;
    this.cornerSourceImg = null;
    this.interactionMode = 'region';
    this.render();
    this.onChange();
  }

  async applyCornerFlatten() {
    if (!this.cornerModeActive || !this.cornerSourceImg) return null;
    const srcImg = this.cornerSourceImg;
    const sw = srcImg.naturalWidth || srcImg.width || 1000;
    const sh = srcImg.naturalHeight || srcImg.height || 1414;

    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true });
    tctx.drawImage(srcImg, 0, 0, sw, sh);
    const srcData = tctx.getImageData(0, 0, sw, sh);

    const srcCornersPx = this.corners.map((c) => ({ x: c.x * sw, y: c.y * sh }));
    const warpedData = warpImageDataPerspective(srcData, srcCornersPx, WARPED_WIDTH, WARPED_HEIGHT);
    if (!warpedData) return null;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = WARPED_WIDTH;
    outCanvas.height = WARPED_HEIGHT;
    const octx = outCanvas.getContext('2d');
    const imgDataObj = new ImageData(warpedData.data, WARPED_WIDTH, WARPED_HEIGHT);
    octx.putImageData(imgDataObj, 0, 0);

    const dataUrl = outCanvas.toDataURL('image/png');
    const flatImg = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = dataUrl;
    });

    this.bgImage = flatImg;
    this.bgSourceCanvas = outCanvas;
    this.cornerModeActive = false;
    this.cornerSourceImg = null;
    this.interactionMode = 'region';
    this.render();
    this.onChange();
    return { canvas: outCanvas, img: flatImg, dataUrl };
  }

  loadRegions(regions) {
    this.regions = regions.map((r) => ({
      ...r,
      bubbles: Array.isArray(r.bubbles) ? r.bubbles.map((b) => ({ ...b })) : null
    }));
    this.selectedId = this.regions[0]?.id || null;
    this.render();
    this.onChange();
  }

  /**
   * Nạp trực tiếp một mẫu JSON chuẩn (có sẵn hoặc vừa nhập) vào trình thiết kế để chỉnh sửa/xuất.
   */
  loadFromTemplateJSON(tpl) {
    if (!tpl || !tpl.sections) return;
    const layout = generateBubbleCoordinates(tpl);
    const regs = [];

    if (Array.isArray(tpl.customBubbles) && tpl.customBubbles.length > 0) {
      // Nhóm theo section (hoặc giữ nguyên từng block nếu có)
      const bySec = {};
      for (const b of layout.bubbles) {
        if (!bySec[b.section]) bySec[b.section] = [];
        bySec[b.section].push(b);
      }
      let idx = 0;
      for (const [sec, list] of Object.entries(bySec)) {
        const minX = Math.min(...list.map((b) => b.x));
        const maxX = Math.max(...list.map((b) => b.x));
        const minY = Math.min(...list.map((b) => b.y));
        const maxY = Math.max(...list.map((b) => b.y));
        regs.push({
          id: `imp_${sec}_${++idx}`,
          type: SECTION_TO_TYPE[sec] || 'mcq_grid',
          section: sec,
          label: `${({ sbd: 'Số báo danh', examCode: 'Mã đề', part1: 'Phần I', part2: 'Phần II', part3: 'Phần III' }[sec] || sec)}`,
          x: Number(minX.toFixed(4)),
          y: Number(minY.toFixed(4)),
          w: Number(Math.max(0.03, maxX - minX).toFixed(4)),
          h: Number(Math.max(0.03, maxY - minY).toFixed(4)),
          rows: sec === 'part3' ? 12 : sec === 'part2' ? 4 : 10,
          cols: sec === 'sbd' ? 6 : sec === 'examCode' ? 3 : sec === 'part2' ? 2 : 4,
          startQuestion: 1,
          questionCount: 1,
          radius: list[0]?.r || 0.0082,
          uncertain: false,
          bubbles: list.map((b) => ({ ...b }))
        });
      }
      this.loadRegions(regs);
      return;
    }

    const s = tpl.sections;
    if (s.sbd) {
      regs.push({
        id: 'imp_sbd',
        type: 'vertical_digits',
        section: 'sbd',
        label: 'Số báo danh',
        x: s.sbd.xStart,
        y: s.sbd.yStart,
        w: Math.max(0.02, s.sbd.xEnd - s.sbd.xStart),
        h: Math.max(0.02, s.sbd.yEnd - s.sbd.yStart),
        rows: (s.sbd.rows || []).length || 10,
        cols: s.sbd.cols || 6,
        startQuestion: 1,
        questionCount: 1,
        radius: s.sbd.radius || 0.0085,
        uncertain: false,
        bubbles: null
      });
    }
    if (s.examCode) {
      regs.push({
        id: 'imp_examCode',
        type: 'vertical_digits',
        section: 'examCode',
        label: 'Mã đề',
        x: s.examCode.xStart,
        y: s.examCode.yStart,
        w: Math.max(0.02, s.examCode.xEnd - s.examCode.xStart),
        h: Math.max(0.02, s.examCode.yEnd - s.examCode.yStart),
        rows: (s.examCode.rows || []).length || 10,
        cols: s.examCode.cols || 3,
        startQuestion: 1,
        questionCount: 1,
        radius: s.examCode.radius || 0.0085,
        uncertain: false,
        bubbles: null
      });
    }
    if (s.part1?.blocks) {
      s.part1.blocks.forEach((b, idx) => {
        regs.push({
          id: `imp_p1_${idx + 1}`,
          type: 'mcq_grid',
          section: 'part1',
          label: `Phần I #${idx + 1}`,
          x: b.xStart,
          y: b.yStart,
          w: Math.max(0.02, b.xEnd - b.xStart),
          h: Math.max(0.02, b.yEnd - b.yStart),
          rows: b.count || 10,
          cols: (s.part1.options || ['A', 'B', 'C', 'D']).length,
          startQuestion: b.startQuestion || 1,
          questionCount: b.count || 10,
          radius: s.part1.radius || 0.0085,
          uncertain: false,
          bubbles: null
        });
      });
    }
    if (s.part2?.blocks) {
      s.part2.blocks.forEach((b, idx) => {
        regs.push({
          id: `imp_p2_${idx + 1}`,
          type: 'true_false_cluster',
          section: 'part2',
          label: `Phần II C.${b.question}`,
          x: Math.min(b.xTrue, b.xFalse),
          y: b.yStart,
          w: Math.max(0.02, Math.abs(b.xFalse - b.xTrue)),
          h: Math.max(0.02, b.yEnd - b.yStart),
          rows: (s.part2.subItems || ['a', 'b', 'c', 'd']).length,
          cols: 2,
          startQuestion: b.question || idx + 1,
          questionCount: 1,
          radius: s.part2.radius || 0.0082,
          uncertain: false,
          bubbles: null
        });
      });
    }
    if (s.part3?.blocks) {
      s.part3.blocks.forEach((b, idx) => {
        regs.push({
          id: `imp_p3_${idx + 1}`,
          type: 'short_answer_grid',
          section: 'part3',
          label: `Phần III C.${b.question}`,
          x: b.xStart,
          y: b.yStart,
          w: Math.max(0.02, b.xEnd - b.xStart),
          h: Math.max(0.02, b.yEnd - b.yStart),
          rows: (s.part3.rows || []).length || 12,
          cols: s.part3.colsPerQuestion || 4,
          startQuestion: b.question || idx + 1,
          questionCount: 1,
          radius: s.part3.radius || 0.0076,
          uncertain: false,
          bubbles: null
        });
      });
    }
    this.loadRegions(regs);
  }

  addRegion(type, targetSection = null) {
    const meta = REGION_TYPE_META[type] || REGION_TYPE_META.mcq_grid;
    const section = targetSection || meta.defaultSection;

    let startQuestion = 1;
    if (section === 'part1') {
      const existing = this.regions.filter((r) => r.section === 'part1');
      startQuestion = existing.reduce((sum, r) => sum + (Number(r.rows) || 0), 1);
    } else if (section === 'part2') {
      const existing = this.regions.filter((r) => r.section === 'part2');
      startQuestion = existing.reduce((sum, r) => sum + (Number(r.questionCount) || 1), 1);
    } else if (section === 'part3') {
      const existing = this.regions.filter((r) => r.section === 'part3');
      startQuestion = existing.reduce((sum, r) => sum + (Number(r.questionCount) || 1), 1);
    }

    const offset = (this.regions.length % 5) * 0.03;
    const region = {
      id: `reg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      type,
      section,
      label: `${meta.label.split('(')[0].trim()} #${this.regions.length + 1}`,
      x: clamp(0.12 + offset, 0.05, 0.68),
      y: clamp(0.14 + offset, 0.05, 0.68),
      w: type === 'true_false_cluster' ? 0.16 : 0.22,
      h: type === 'true_false_cluster' ? 0.09 : 0.20,
      rows: meta.defaultRows,
      cols: meta.defaultCols,
      startQuestion,
      questionCount: type === 'true_false_cluster' ? 2 : 1,
      radius: 0.0082,
      uncertain: false,
      bubbles: null
    };

    this.regions.push(region);
    this.selectedId = region.id;
    this.render();
    this.onChange();
    return region;
  }

  getSelectedRegion() {
    return this.regions.find((r) => r.id === this.selectedId) || null;
  }

  updateSelectedRegion(patch) {
    const reg = this.getSelectedRegion();
    if (!reg) return;
    // Nếu người dùng đổi số hàng/cột trên vùng lưới -> bỏ mảng bubbles cố định để lưới sinh lại theo rows/cols mới
    if (('rows' in patch || 'cols' in patch || 'questionCount' in patch) && reg.bubbles) {
      reg.bubbles = null;
    }
    Object.assign(reg, patch);
    if ('section' in patch) {
      reg.type = SECTION_TO_TYPE[patch.section] || reg.type;
      reg.uncertain = false;
      this.relabelRegionBubbles(reg);
    } else if ('startQuestion' in patch && reg.bubbles) {
      this.relabelRegionBubbles(reg);
    }
    this.render();
    this.onChange();
  }

  /**
   * Đánh lại nhãn (section, question, subItem, value) cho mảng bubbles của 1 vùng khi người dùng đổi loại vùng hoặc số câu bắt đầu.
   */
  relabelRegionBubbles(reg) {
    if (!Array.isArray(reg.bubbles) || reg.bubbles.length === 0) return;
    const sorted = [...reg.bubbles].sort((a, b) => a.y - b.y || a.x - b.x);
    const tolY = (reg.radius || 0.0082) * 0.9;
    const rows = [];
    for (const b of sorted) {
      const last = rows[rows.length - 1];
      if (last && Math.abs(b.y - last[0].y) <= tolY) {
        last.push(b);
      } else {
        rows.push([b]);
      }
    }
    rows.forEach((r) => r.sort((a, b) => a.x - b.x));

    const digits = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
    const p3Rows = ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
    const mcqOpts = ['A', 'B', 'C', 'D', 'E', 'F'];
    const tfSubs = ['a', 'b', 'c', 'd'];
    const startQ = Number(reg.startQuestion) || 1;

    rows.forEach((rowList, rIdx) => {
      rowList.forEach((b, cIdx) => {
        b.section = reg.section;
        if (reg.section === 'sbd' || reg.section === 'examCode') {
          b.question = null;
          b.subItem = cIdx;
          b.value = digits[rIdx] ?? String(rIdx);
          b.id = `${reg.section}_c${cIdx}_${b.value}`;
        } else if (reg.section === 'part1') {
          b.question = startQ + rIdx;
          b.subItem = null;
          b.value = mcqOpts[cIdx] || String(cIdx + 1);
          b.id = `part1_q${b.question}_${b.value}`;
        } else if (reg.section === 'part2') {
          const qOffset = Math.floor(cIdx / 2);
          b.question = startQ + qOffset;
          b.subItem = tfSubs[rIdx] || String.fromCharCode(97 + rIdx);
          b.value = cIdx % 2 === 0 ? 'Đ' : 'S';
          b.id = `part2_q${b.question}_${b.subItem}_${b.value === 'Đ' ? 'D' : 'S'}`;
        } else if (reg.section === 'part3') {
          b.question = startQ;
          b.subItem = cIdx;
          b.value = p3Rows[rIdx] ?? String(rIdx);
          b.id = `part3_q${b.question}_c${cIdx}_${b.value}`;
        }
      });
    });
  }

  deleteSelectedRegion() {
    if (!this.selectedId) return;
    this.regions = this.regions.filter((r) => r.id !== this.selectedId);
    this.selectedId = this.regions[0]?.id || null;
    this.render();
    this.onChange();
  }

  clearAll() {
    this.regions = [];
    this.selectedId = null;
    this.render();
    this.onChange();
  }

  getNormPoint(evt) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: clamp((evt.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((evt.clientY - rect.top) / rect.height, 0, 1)
    };
  }

  ensureRegionHasExplicitBubbles(reg) {
    if (Array.isArray(reg.bubbles) && reg.bubbles.length > 0) return;
    const tmpTpl = this.buildTemplateJSON({ id: 'tmp', name: 'tmp' });
    const layout = generateBubbleCoordinates(tmpTpl);
    reg.bubbles = layout.bubbles
      .filter((b) => b.section === reg.section && b.x >= reg.x - 0.02 && b.x <= reg.x + reg.w + 0.02 && b.y >= reg.y - 0.02 && b.y <= reg.y + reg.h + 0.02)
      .map((b) => ({ ...b }));
  }

  bindPointerEvents() {
    this.canvas.style.touchAction = 'none';

    this.canvas.addEventListener('pointerdown', (e) => {
      const pt = this.getNormPoint(e);

      // 1. Chế độ kéo 4 góc căn phẳng
      if (this.cornerModeActive) {
        let bestIdx = -1;
        let bestD = 0.09;
        this.corners.forEach((c, idx) => {
          const d = Math.hypot(pt.x - c.x, pt.y - c.y);
          if (d < bestD) { bestD = d; bestIdx = idx; }
        });
        if (bestIdx >= 0) {
          this.activeCornerIdx = bestIdx;
          this.canvas.setPointerCapture(e.pointerId);
        }
        return;
      }

      // 2. Chế độ Thêm ô thủ công vào vùng đang chọn
      if (this.interactionMode === 'add_bubble') {
        let reg = this.getSelectedRegion();
        if (!reg) {
          reg = this.regions.find((r) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) || this.regions[0];
        }
        if (!reg) return;
        this.selectedId = reg.id;
        this.ensureRegionHasExplicitBubbles(reg);
        reg.bubbles.push({
          id: `${reg.section}_manual_${Date.now().toString(36)}`,
          section: reg.section,
          question: reg.startQuestion || 1,
          subItem: 0,
          value: reg.section === 'part1' ? 'A' : reg.section === 'part2' ? 'Đ' : '0',
          x: Number(pt.x.toFixed(5)),
          y: Number(pt.y.toFixed(5)),
          r: reg.radius || 0.0082
        });
        // Mở rộng khung vùng nếu ô mới nằm hơi ra ngoài
        const minX = Math.min(reg.x, pt.x);
        const minY = Math.min(reg.y, pt.y);
        const maxX = Math.max(reg.x + reg.w, pt.x);
        const maxY = Math.max(reg.y + reg.h, pt.y);
        reg.x = Number(minX.toFixed(4));
        reg.y = Number(minY.toFixed(4));
        reg.w = Number(Math.max(0.02, maxX - minX).toFixed(4));
        reg.h = Number(Math.max(0.02, maxY - minY).toFixed(4));
        this.relabelRegionBubbles(reg);
        this.render();
        this.onChange();
        return;
      }

      // 3. Chế độ Xóa ô khi bấm trực tiếp vào ô
      if (this.interactionMode === 'delete_bubble') {
        let bestReg = null;
        let bestIdx = -1;
        let bestDist = 0.026;
        for (const r of this.regions) {
          if (!Array.isArray(r.bubbles)) continue;
          r.bubbles.forEach((b, idx) => {
            const d = Math.hypot(pt.x - b.x, pt.y - b.y);
            if (d < bestDist) {
              bestDist = d;
              bestReg = r;
              bestIdx = idx;
            }
          });
        }
        if (bestReg && bestIdx >= 0) {
          bestReg.bubbles.splice(bestIdx, 1);
          this.relabelRegionBubbles(bestReg);
          this.selectedId = bestReg.id;
          this.render();
          this.onChange();
        }
        return;
      }

      // 4. Chế độ kéo thả / co giãn vùng mặc định
      const handleTol = 0.032;
      for (let i = this.regions.length - 1; i >= 0; i--) {
        const r = this.regions[i];
        const nearHandle =
          Math.abs(pt.x - (r.x + r.w)) <= handleTol &&
          Math.abs(pt.y - (r.y + r.h)) <= handleTol;

        if (nearHandle) {
          this.selectedId = r.id;
          this.dragState = {
            mode: 'resize',
            regionId: r.id,
            startX: pt.x,
            startY: pt.y,
            orig: { ...r, bubbles: r.bubbles ? r.bubbles.map((b) => ({ ...b })) : null }
          };
          this.canvas.setPointerCapture(e.pointerId);
          this.render();
          this.onChange();
          return;
        }

        const inside = pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
        if (inside) {
          this.selectedId = r.id;
          this.dragState = {
            mode: 'move',
            regionId: r.id,
            startX: pt.x,
            startY: pt.y,
            orig: { ...r, bubbles: r.bubbles ? r.bubbles.map((b) => ({ ...b })) : null }
          };
          this.canvas.setPointerCapture(e.pointerId);
          this.render();
          this.onChange();
          return;
        }
      }

      this.selectedId = null;
      this.render();
      this.onChange();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const pt = this.getNormPoint(e);

      if (this.cornerModeActive && this.activeCornerIdx >= 0) {
        this.corners[this.activeCornerIdx] = {
          x: Number(clamp(pt.x, 0.01, 0.99).toFixed(4)),
          y: Number(clamp(pt.y, 0.01, 0.99).toFixed(4))
        };
        this.render();
        return;
      }

      if (!this.dragState) return;
      const reg = this.regions.find((r) => r.id === this.dragState.regionId);
      if (!reg) return;

      const dx = pt.x - this.dragState.startX;
      const dy = pt.y - this.dragState.startY;
      const { orig } = this.dragState;

      if (this.dragState.mode === 'move') {
        const newX = Number(clamp(orig.x + dx, 0.01, 0.99 - orig.w).toFixed(4));
        const newY = Number(clamp(orig.y + dy, 0.01, 0.99 - orig.h).toFixed(4));
        const actualDx = newX - orig.x;
        const actualDy = newY - orig.y;
        reg.x = newX;
        reg.y = newY;
        if (Array.isArray(orig.bubbles)) {
          reg.bubbles = orig.bubbles.map((b) => ({
            ...b,
            x: Number(clamp(b.x + actualDx, 0.005, 0.995).toFixed(5)),
            y: Number(clamp(b.y + actualDy, 0.005, 0.995).toFixed(5))
          }));
        }
      } else if (this.dragState.mode === 'resize') {
        const newW = Number(clamp(orig.w + dx, 0.03, 0.99 - orig.x).toFixed(4));
        const newH = Number(clamp(orig.h + dy, 0.03, 0.99 - orig.y).toFixed(4));
        reg.w = newW;
        reg.h = newH;
        if (Array.isArray(orig.bubbles) && orig.w > 0 && orig.h > 0) {
          const sx = newW / orig.w;
          const sy = newH / orig.h;
          reg.bubbles = orig.bubbles.map((b) => ({
            ...b,
            x: Number(clamp(orig.x + (b.x - orig.x) * sx, 0.005, 0.995).toFixed(5)),
            y: Number(clamp(orig.y + (b.y - orig.y) * sy, 0.005, 0.995).toFixed(5))
          }));
        }
      }

      this.render();
      this.onChange();
    });

    const endDrag = () => {
      this.dragState = null;
      this.activeCornerIdx = -1;
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);
  }

  render() {
    const W = 707;
    const H = 1000;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, W, H);

    // Chế độ kéo 4 góc căn phẳng
    if (this.cornerModeActive && this.cornerSourceImg) {
      ctx.drawImage(this.cornerSourceImg, 0, 0, W, H);
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.fillRect(0, 0, W, H);

      ctx.beginPath();
      this.corners.forEach((c, idx) => {
        const px = c.x * W;
        const py = c.y * H;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      const labels = ['1', '2', '3', '4'];
      this.corners.forEach((c, idx) => {
        const px = c.x * W;
        const py = c.y * H;
        ctx.beginPath();
        ctx.arc(px, py, 16, 0, Math.PI * 2);
        ctx.fillStyle = '#0f766e';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 14px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labels[idx], px, py);
      });
      ctx.restore();
      return;
    }

    // Nền giấy hoặc ảnh phiếu người dùng tải lên
    if (this.bgImage) {
      ctx.drawImage(this.bgImage, 0, 0, W, H);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#f1f5f9';
      ctx.lineWidth = 1;
      for (let x = 0; x <= W; x += W / 10) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
      }
      for (let y = 0; y <= H; y += H / 10) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
    }

    // 4 dấu định vị góc chuẩn
    ctx.fillStyle = '#0f172a';
    [[10, 10], [W - 26, 10], [10, H - 26], [W - 26, H - 26]].forEach(([fx, fy]) => {
      ctx.fillRect(fx, fy, 16, 16);
    });

    // Vẽ từng khung vùng & các ô tròn bên trong
    for (const r of this.regions) {
      const baseColor = SECTION_COLORS[r.section] || (REGION_TYPE_META[r.type]?.color) || '#0f766e';
      const color = r.uncertain ? UNCERTAIN_COLOR : baseColor;
      const isSelected = r.id === this.selectedId;
      const rx = r.x * W;
      const ry = r.y * H;
      const rw = r.w * W;
      const rh = r.h * H;

      ctx.save();
      ctx.fillStyle = r.uncertain ? 'rgba(234, 179, 8, 0.22)' : (isSelected ? `${color}22` : `${color}12`);
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 3 : 1.8;
      if (r.uncertain) ctx.setLineDash([6, 4]);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.setLineDash([]);

      // Nếu vùng có mảng tọa độ ô đã dò/chỉnh tay -> vẽ chính xác từng ô đó
      if (Array.isArray(r.bubbles) && r.bubbles.length > 0) {
        ctx.strokeStyle = color;
        ctx.lineWidth = this.interactionMode === 'delete_bubble' ? 1.8 : 1.25;
        for (const b of r.bubbles) {
          const cx = b.x * W;
          const cy = b.y * H;
          const rad = Math.max(3, (b.r || 0.0082) * W);
          ctx.beginPath();
          ctx.arc(cx, cy, rad, 0, Math.PI * 2);
          ctx.stroke();
          if (this.interactionMode === 'delete_bubble') {
            ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
            ctx.fill();
          }
        }
      } else {
        const cols = Math.max(1, Number(r.type === 'true_false_cluster' ? (r.questionCount || 1) * 2 : r.cols) || 1);
        const rows = Math.max(1, Number(r.rows) || 1);
        const rad = Math.max(3, Math.min(8, Math.min(rw / (cols * 2.5), rh / (rows * 2.5))));
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.1;
        for (let c = 0; c < cols; c++) {
          const cx = cols === 1 ? rx + rw / 2 : rx + (rw * c) / (cols - 1);
          for (let row = 0; row < rows; row++) {
            const cy = rows === 1 ? ry + rh / 2 : ry + (rh * row) / (rows - 1);
            ctx.beginPath();
            ctx.arc(cx, cy, rad, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      // Nhãn tên vùng (tự đo bề rộng và kẹp trong khung canvas để không bị tràn/cắt chữ)
      const secTitleMap = { sbd: 'SBD', examCode: 'MÃ ĐỀ', part1: 'PHẦN I', part2: 'PHẦN II', part3: 'PHẦN III' };
      const countText = Array.isArray(r.bubbles) ? `${r.bubbles.length} ô` : `${r.rows}×${r.cols}`;
      const tagText = `${r.uncertain ? '⚠ ' : ''}${secTitleMap[r.section] || r.section.toUpperCase()} (${countText})`;
      ctx.font = 'bold 11px sans-serif';
      const measuredW = Math.ceil(ctx.measureText(tagText).width) + 14;
      const tagW = Math.min(W - 8, Math.max(88, measuredW));
      const tagX = Math.max(2, Math.min(rx, W - tagW - 2));
      const tagY = Math.max(2, ry - 22);
      ctx.fillStyle = color;
      ctx.fillRect(tagX, tagY, tagW, 20);
      ctx.fillStyle = r.uncertain ? '#1e293b' : '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tagText, tagX + 7, tagY + 10, tagW - 14);

      // Tay nắm co giãn góc dưới-phải
      if (isSelected && this.interactionMode === 'region') {
        ctx.fillStyle = color;
        ctx.fillRect(rx + rw - 10, ry + rh - 10, 14, 14);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(rx + rw - 10, ry + rh - 10, 14, 14);
      }
      ctx.restore();
    }
  }

  /**
   * Biên dịch toàn bộ các vùng (và customBubbles nếu có) thành JSON chuẩn của templates.js
   */
  buildTemplateJSON({ id, name, paperSize = 'A4' }) {
    const cleanId = (id || `custom_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const sections = {};

    const sbdReg = this.regions.find((r) => r.section === 'sbd');
    if (sbdReg) {
      sections.sbd = {
        type: 'grid_digits',
        label: 'Số báo danh',
        cols: Number(sbdReg.cols) || 6,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].slice(0, Number(sbdReg.rows) || 10),
        xStart: Number(sbdReg.x.toFixed(4)),
        xEnd: Number((sbdReg.x + sbdReg.w).toFixed(4)),
        yStart: Number(sbdReg.y.toFixed(4)),
        yEnd: Number((sbdReg.y + sbdReg.h).toFixed(4)),
        radius: Number(sbdReg.radius) || 0.0085
      };
    }

    const codeReg = this.regions.find((r) => r.section === 'examCode');
    if (codeReg) {
      sections.examCode = {
        type: 'grid_digits',
        label: 'Mã đề thi',
        cols: Number(codeReg.cols) || 3,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].slice(0, Number(codeReg.rows) || 10),
        xStart: Number(codeReg.x.toFixed(4)),
        xEnd: Number((codeReg.x + codeReg.w).toFixed(4)),
        yStart: Number(codeReg.y.toFixed(4)),
        yEnd: Number((codeReg.y + codeReg.h).toFixed(4)),
        radius: Number(codeReg.radius) || 0.0085
      };
    }

    const p1Regs = this.regions.filter((r) => r.section === 'part1');
    let p1Total = 0;
    if (p1Regs.length > 0) {
      const blocks = p1Regs.map((r) => {
        const count = Number(r.rows) || 10;
        p1Total += count;
        return {
          startQuestion: Number(r.startQuestion) || 1,
          count,
          xStart: Number(r.x.toFixed(4)),
          xEnd: Number((r.x + r.w).toFixed(4)),
          yStart: Number(r.y.toFixed(4)),
          yEnd: Number((r.y + r.h).toFixed(4))
        };
      });
      const optCount = Math.min(6, Math.max(2, Number(p1Regs[0].cols) || 4));
      sections.part1 = {
        type: 'mcq',
        label: `Phần I - ${p1Total} câu trắc nghiệm`,
        totalQuestions: p1Total,
        options: ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, optCount),
        radius: Number(p1Regs[0].radius) || 0.0085,
        blocks
      };
    }

    const p2Regs = this.regions.filter((r) => r.section === 'part2');
    let p2Total = 0;
    if (p2Regs.length > 0) {
      const blocks = [];
      for (const r of p2Regs) {
        const qCount = Math.max(1, Number(r.questionCount) || 1);
        const startQ = Number(r.startQuestion) || 1;
        const stepW = r.w / (qCount * 2 - 1 || 1);
        for (let i = 0; i < qCount; i++) {
          const xTrue = r.x + stepW * (i * 2);
          const xFalse = qCount === 1 ? r.x + r.w : r.x + stepW * (i * 2 + 1);
          blocks.push({
            question: startQ + i,
            xTrue: Number(xTrue.toFixed(4)),
            xFalse: Number(xFalse.toFixed(4)),
            yStart: Number(r.y.toFixed(4)),
            yEnd: Number((r.y + r.h).toFixed(4))
          });
          p2Total++;
        }
      }
      sections.part2 = {
        type: 'true_false',
        label: `Phần II - ${p2Total} câu Đúng/Sai`,
        totalQuestions: p2Total,
        subItems: ['a', 'b', 'c', 'd'],
        options: ['Đ', 'S'],
        radius: Number(p2Regs[0].radius) || 0.0082,
        blocks
      };
    }

    const p3Regs = this.regions.filter((r) => r.section === 'part3');
    let p3Total = 0;
    if (p3Regs.length > 0) {
      const blocks = p3Regs.map((r) => {
        p3Total++;
        return {
          question: Number(r.startQuestion) || p3Total,
          xStart: Number(r.x.toFixed(4)),
          xEnd: Number((r.x + r.w).toFixed(4)),
          yStart: Number(r.y.toFixed(4)),
          yEnd: Number((r.y + r.h).toFixed(4))
        };
      });
      sections.part3 = {
        type: 'short_answer',
        label: `Phần III - ${p3Total} câu trả lời ngắn`,
        totalQuestions: p3Total,
        colsPerQuestion: Number(p3Regs[0].cols) || 4,
        rows: ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        rowAllowedCols: { '-': [0], ',': [1, 2] },
        radius: Number(p3Regs[0].radius) || 0.0076,
        blocks
      };
    }

    // Nếu có vùng chứa tọa độ ô đã dò/chỉnh tay -> tổng hợp customBubbles để lưu chính xác từng ô
    const hasExactBubbles = this.regions.some((r) => Array.isArray(r.bubbles) && r.bubbles.length > 0);
    let customBubbles = null;
    if (hasExactBubbles) {
      customBubbles = [];
      for (const r of this.regions) {
        if (Array.isArray(r.bubbles) && r.bubbles.length > 0) {
          r.bubbles.forEach((b) => customBubbles.push({ ...b }));
        }
      }
    }

    const out = {
      id: cleanId,
      name: name || `Mẫu phiếu tùy chỉnh (${cleanId})`,
      shortName: (name || cleanId).slice(0, 18),
      description: `Mẫu phiếu tự thiết kế • P.I: ${p1Total} câu • P.II: ${p2Total} câu • P.III: ${p3Total} câu`,
      paperSize,
      aspectRatio: 0.707,
      referenceFrame: 'fiducial_4_corners',
      isCustom: true,
      fiducials: [
        { id: 'tl', x: 0.0, y: 0.0 },
        { id: 'tr', x: 1.0, y: 0.0 },
        { id: 'bl', x: 0.0, y: 1.0 },
        { id: 'br', x: 1.0, y: 1.0 }
      ],
      defaultLimits: { part1: p1Total, part2: p2Total, part3: p3Total },
      sections
    };
    if (customBubbles && customBubbles.length > 0) {
      out.customBubbles = customBubbles;
    }
    return out;
  }
}
