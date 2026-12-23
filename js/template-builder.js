/**
 * js/template-builder.js
 * Trình thiết kế mẫu phiếu OMR trực quan (Template Builder):
 * - Tải ảnh mẫu phiếu bất kỳ lên làm nền
 * - Kéo thả & co giãn khung vùng bằng chuột hoặc cảm ứng (Pointer Events)
 * - Hỗ trợ 4 loại vùng: vertical_digits, mcq_grid, true_false_cluster, short_answer_grid
 * - Sinh JSON chuẩn tương thích hoàn toàn với templates.js & omr-engine.js
 */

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

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export class TemplateBuilderController {
  constructor(canvasEl, onChangeCallback = () => {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.onChange = onChangeCallback;
    this.bgImage = null;
    this.regions = [];
    this.selectedId = null;

    this.dragState = null; // { mode: 'move'|'resize', regionId, startX, startY, orig }
    this.bindPointerEvents();
    this.render();
  }

  setBackgroundImage(imgEl) {
    this.bgImage = imgEl;
    this.render();
  }

  loadRegions(regions) {
    this.regions = regions.map((r) => ({ ...r }));
    this.selectedId = this.regions[0]?.id || null;
    this.render();
    this.onChange();
  }

  addRegion(type, targetSection = null) {
    const meta = REGION_TYPE_META[type] || REGION_TYPE_META.mcq_grid;
    const section = targetSection || meta.defaultSection;

    // Tính số câu bắt đầu tiếp theo tự động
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
      radius: 0.0082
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
    Object.assign(reg, patch);
    this.render();
    this.onChange();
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

  bindPointerEvents() {
    this.canvas.style.touchAction = 'none';

    this.canvas.addEventListener('pointerdown', (e) => {
      const pt = this.getNormPoint(e);
      const handleTol = 0.032;

      // Duyệt ngược để ưu tiên vùng nằm trên cùng
      for (let i = this.regions.length - 1; i >= 0; i--) {
        const r = this.regions[i];
        const nearHandle =
          Math.abs(pt.x - (r.x + r.w)) <= handleTol &&
          Math.abs(pt.y - (r.y + r.h)) <= handleTol;

        if (nearHandle) {
          this.selectedId = r.id;
          this.dragState = { mode: 'resize', regionId: r.id, startX: pt.x, startY: pt.y, orig: { ...r } };
          this.canvas.setPointerCapture(e.pointerId);
          this.render();
          this.onChange();
          return;
        }

        const inside = pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
        if (inside) {
          this.selectedId = r.id;
          this.dragState = { mode: 'move', regionId: r.id, startX: pt.x, startY: pt.y, orig: { ...r } };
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
      if (!this.dragState) return;
      const pt = this.getNormPoint(e);
      const reg = this.regions.find((r) => r.id === this.dragState.regionId);
      if (!reg) return;

      const dx = pt.x - this.dragState.startX;
      const dy = pt.y - this.dragState.startY;
      const { orig } = this.dragState;

      if (this.dragState.mode === 'move') {
        reg.x = Number(clamp(orig.x + dx, 0.01, 0.99 - orig.w).toFixed(4));
        reg.y = Number(clamp(orig.y + dy, 0.01, 0.99 - orig.h).toFixed(4));
      } else if (this.dragState.mode === 'resize') {
        reg.w = Number(clamp(orig.w + dx, 0.04, 0.99 - orig.x).toFixed(4));
        reg.h = Number(clamp(orig.h + dy, 0.04, 0.99 - orig.y).toFixed(4));
      }

      this.render();
      this.onChange();
    });

    const endDrag = () => {
      this.dragState = null;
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

    // Nền giấy hoặc ảnh phiếu người dùng tải lên
    if (this.bgImage) {
      ctx.drawImage(this.bgImage, 0, 0, W, H);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(0, 0, W, H);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, H);
      // Lưới caro nhạt hỗ trợ căn tọa độ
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

    // Vẽ 4 dấu định vị góc chuẩn
    ctx.fillStyle = '#0f172a';
    [[10, 10], [W - 26, 10], [10, H - 26], [W - 26, H - 26]].forEach(([fx, fy]) => {
      ctx.fillRect(fx, fy, 16, 16);
    });

    // Vẽ từng khung vùng & lưới vòng tròn bên trong
    for (const r of this.regions) {
      const meta = REGION_TYPE_META[r.type] || REGION_TYPE_META.mcq_grid;
      const color = meta.color;
      const isSelected = r.id === this.selectedId;
      const rx = r.x * W;
      const ry = r.y * H;
      const rw = r.w * W;
      const rh = r.h * H;

      ctx.save();
      ctx.fillStyle = isSelected ? `${color}22` : `${color}12`;
      ctx.fillRect(rx, ry, rw, rh);
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 3 : 1.8;
      ctx.strokeRect(rx, ry, rw, rh);

      // Vẽ chấm lưới minh họa số hàng / cột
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

      // Nhãn tên vùng
      ctx.fillStyle = color;
      ctx.fillRect(rx, Math.max(0, ry - 20), Math.min(rw + 40, 175), 20);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px sans-serif';
      ctx.fillText(`${r.section.toUpperCase()} (${rows}x${cols})`, rx + 6, Math.max(14, ry - 6));

      // Tay nắm co giãn góc dưới-phải
      if (isSelected) {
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
   * Biên dịch toàn bộ các vùng đã vẽ thành JSON chuẩn của templates.js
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

    // Phần I (nhiều khối mcq_grid)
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

    // Phần II (true_false_cluster)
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

    // Phần III (short_answer_grid)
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

    return {
      id: cleanId,
      name: name || `Mẫu tùy chỉnh (${cleanId})`,
      shortName: (name || cleanId).slice(0, 18),
      description: `Mẫu tự thiết kế • P.I: ${p1Total} câu • P.II: ${p2Total} câu • P.III: ${p3Total} câu`,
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
  }
}
