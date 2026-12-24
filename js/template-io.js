/**
 * js/template-io.js
 * Xuất / Nhập mẫu phiếu ngoại tuyến 100%:
 * - Xuất PDF A4 đúng tỉ lệ (210×297 mm) có đủ 4 ô vuông đen định vị góc (jsPDF ngoại tuyến)
 * - Xuất Word (.docx) A4 đúng tỉ lệ có đủ 4 ô vuông đen định vị góc (docx ngoại tuyến)
 * - Xuất ảnh PNG độ phân giải cao (1414×2000) có đủ 4 ô vuông đen định vị góc
 * - Xuất tệp JSON chuẩn (giữ nguyên tọa độ customBubbles nếu có)
 * - Xuất bản in có bổ sung 4 ô vuông đen định vị góc cho mẫu tải ngoài bị thiếu góc
 * - Nhập tệp PDF nhiều trang (cho phép chọn trang) bằng pdf.js ngoại tuyến
 * - Phát hiện tệp .doc / .docx để hướng dẫn lưu sang PDF trước khi nhập
 */

import { generateBubbleCoordinates } from './templates.js';

const A4_W_MM = 210;
const A4_H_MM = 297;
const FID_MARGIN_MM = 10;
const FID_SIZE_MM = 8;

const SECTION_LABELS_VI = {
  sbd: 'SỐ BÁO DANH',
  examCode: 'MÃ ĐỀ',
  part1: 'PHẦN I (ABCD)',
  part2: 'PHẦN II (ĐÚNG / SAI)',
  part3: 'PHẦN III (TRẢ LỜI NGẮN)'
};

const SECTION_LABELS_ASCII = {
  sbd: 'SO BAO DANH',
  examCode: 'MA DE',
  part1: 'PHAN I (ABCD)',
  part2: 'PHAN II (DUNG / SAI)',
  part3: 'PHAN III (TRA LOI NGAN)'
};

export function isWordDocumentFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return (
    name.endsWith('.doc') ||
    name.endsWith('.docx') ||
    type.includes('msword') ||
    type.includes('wordprocessingml')
  );
}

export function isPdfFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return name.endsWith('.pdf') || type === 'application/pdf';
}

export function isJsonFile(file) {
  if (!file) return false;
  const name = String(file.name || '').toLowerCase();
  const type = String(file.type || '').toLowerCase();
  return name.endsWith('.json') || type === 'application/json';
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeName(name, fallback = 'mau-phieu-omr') {
  return String(name || fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;
}

/**
 * Vẽ mẫu phiếu A4 độ phân giải cao lên Canvas (có đủ 4 ô vuông đen định vị ở 4 góc).
 * Tâm 4 ô vuông định vị khớp tuyệt đối với hệ tọa độ chuẩn hóa [0..1] của omr-engine.js.
 */
const INFO_KEY = 'omr_sheet_info';
const INFO_FIELDS = [['school', 'Tên trường'], ['exam', 'Tên kỳ thi'], ['subject', 'Môn thi'], ['date', 'Ngày thi']];

function getSheetInfo() {
  try { return JSON.parse(localStorage.getItem(INFO_KEY)) || {}; } catch { return {}; }
}

/** Các dòng phần đầu phiếu, dùng chung cho PDF, PNG và Word. */
function headerLines() {
  const i = getSheetInfo();
  const dots = '.....................';
  return [
    (i.school || `Trường: ${dots}`),
    'PHIẾU TRẢ LỜI TRẮC NGHIỆM',
    `Kỳ thi: ${i.exam || dots}`,
    `Môn: ${i.subject || '..........'}    Ngày thi: ${i.date || '....../....../........'}`,
    `Họ và tên: ${dots}${dots}`,
    'Lớp: ..........    Phòng thi: ..........    Ngày sinh: ....../....../........',
    'Giám thị 1: ....................    Giám thị 2: ....................'
  ];
}

export function attachSheetInfoForm(anchor) {
  if (!anchor) return;
  const box = document.createElement('details');
  box.className = 'w-full rounded-xl border border-slate-200 bg-white p-3 text-xs';
  const title = document.createElement('summary');
  title.className = 'font-semibold text-slate-800 cursor-pointer';
  title.textContent = 'Thông tin in trên phiếu';
  box.appendChild(title);
  const info = getSheetInfo();
  for (const [key, label] of INFO_FIELDS) {
    const wrap = document.createElement('label');
    wrap.className = 'block mt-2 text-slate-600';
    wrap.textContent = label;
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = 60;
    input.value = info[key] || '';
    input.className = 'mt-1 w-full min-h-[2.5rem] px-3 rounded-lg border border-slate-300';
    input.addEventListener('input', () => {
      try { localStorage.setItem(INFO_KEY, JSON.stringify({ ...getSheetInfo(), [key]: input.value.trim() })); } catch {}
    });
    wrap.appendChild(input);
    box.appendChild(wrap);
  }
  anchor.before(box);
}

export function renderTemplatePrintableCanvas(template, { width = 1414, height = 2000, header = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Nền giấy trắng tinh
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  // 4 ô vuông đen định vị góc (tâm cách mép 14mm / 210mm = 0.06667 theo X, 14mm / 297mm = 0.04714 theo Y)
  const padX = Math.round((FID_MARGIN_MM + FID_SIZE_MM / 2) / A4_W_MM * width);
  const padY = Math.round((FID_MARGIN_MM + FID_SIZE_MM / 2) / A4_H_MM * height);
  const fidW = Math.round((FID_SIZE_MM / A4_W_MM) * width);
  const fidH = Math.round((FID_SIZE_MM / A4_H_MM) * height);

  const innerW = width - 2 * padX;
  const innerH = height - 2 * padY;

  ctx.fillStyle = '#000000';
  [
    [padX - fidW / 2, padY - fidH / 2],
    [width - padX - fidW / 2, padY - fidH / 2],
    [padX - fidW / 2, height - padY - fidH / 2],
    [width - padX - fidW / 2, height - padY - fidH / 2]
  ].forEach(([fx, fy]) => {
    ctx.fillRect(Math.round(fx), Math.round(fy), fidW, fidH);
  });

  const layout = generateBubbleCoordinates(template);

  // Tính giới hạn bề rộng tối đa cho tiêu đề ở góc trên trái để không bao giờ đè lên vùng SBD/Mã đề
  let headerMaxW = Math.round(innerW * 0.56);
  for (const box of Object.values(layout.sectionBoxes || {})) {
    if (box.y0 < 0.14 && box.x0 > 0.25) {
      headerMaxW = Math.min(headerMaxW, Math.max(260, Math.round(box.x0 * innerW - 64)));
    }
  }

  // Tiêu đề phiếu ở góc trên trái
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (header) {
    headerLines().forEach((line, i) => {
      ctx.fillStyle = '#0f172a';
      ctx.font = `${i < 2 ? 'bold ' : ''}${Math.round(width * (i === 1 ? 0.019 : 0.0125))}px sans-serif`;
      ctx.fillText(line, padX + 48, padY + 34 + i * 34, headerMaxW);
    });
  }

  // Vẽ khung mờ và nhãn vùng
  for (const [secKey, box] of Object.entries(layout.sectionBoxes || {})) {
    const bx = padX + box.x0 * innerW;
    const by = padY + box.y0 * innerH;
    const bw = (box.x1 - box.x0) * innerW;
    const bh = (box.y1 - box.y0) * innerH;
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, by, bw, bh);

    ctx.fillStyle = '#0f172a';
    ctx.font = `bold ${Math.round(width * 0.011)}px sans-serif`;
    const labelText = SECTION_LABELS_VI[secKey] || secKey.toUpperCase();
    const lift = secKey === 'part2' || secKey === 'part3' ? 28 : secKey === 'sbd' || secKey === 'examCode' ? 38 : 6;
    ctx.fillText(labelText, bx + 4, Math.max(padY + 14, by - lift), Math.max(80, bw - 4));
  }

  // Vẽ từng ô tròn chuẩn xác tuyệt đối theo hệ tọa độ chuẩn hóa
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const drawnQLabels = new Set();

  for (const b of layout.bubbles) {
    const cx = padX + b.x * innerW;
    const cy = padY + b.y * innerH;
    const r = Math.max(5, b.r * innerW);

    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = Math.max(1.8, width * 0.0016);
    ctx.stroke();

    // Ký tự nhạt bên trong ô (đủ đọc cho thí sinh, không làm tối ngưỡng nhận diện)
    ctx.fillStyle = '#64748b';
    ctx.font = `600 ${Math.max(8, Math.round(r * 0.95))}px sans-serif`;
    ctx.fillText(String(b.value || ''), cx, cy + 0.5);

    // Nhãn số câu bên trái câu Phần I
    if (b.section === 'part1' && b.value === 'A') {
      const qKey = `p1_${b.question}`;
      if (!drawnQLabels.has(qKey)) {
        drawnQLabels.add(qKey);
        ctx.save();
        ctx.textAlign = 'right';
        ctx.fillStyle = '#0f172a';
        ctx.font = `bold ${Math.max(9, Math.round(r * 0.95))}px sans-serif`;
        ctx.fillText(`${b.question}`, cx - r * 1.5, cy + 0.5);
        ctx.restore();
      }
    }
  }

  // Ô viết số phía trên SBD và mã đề, nhãn "Câu n" cho phần II, III
  const groups = new Map();
  for (const b of layout.bubbles) {
    const digits = b.section === 'sbd' || b.section === 'examCode';
    if (!digits && b.section !== 'part2' && b.section !== 'part3') continue;
    const key = digits ? `${b.section}_${Math.round(b.x * 1000)}` : `${b.section}_${b.question}`;
    const g = groups.get(key) || { digits, b, x0: b.x, x1: b.x, y0: b.y };
    g.x0 = Math.min(g.x0, b.x);
    g.x1 = Math.max(g.x1, b.x);
    g.y0 = Math.min(g.y0, b.y);
    groups.set(key, g);
  }
  ctx.fillStyle = '#0f172a';
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  ctx.textAlign = 'center';
  ctx.font = `bold ${Math.round(width * 0.0095)}px sans-serif`;
  for (const g of groups.values()) {
    const cx = padX + ((g.x0 + g.x1) / 2) * innerW;
    const top = padY + layout.sectionBoxes[g.b.section].y0 * innerH;
    if (g.digits) {
      const size = g.b.r * innerW * 2;
      ctx.strokeRect(cx - size / 2, top - size - 6, size, size);
    } else {
      ctx.fillText(`Câu ${g.b.question}`, cx, top - 8);
    }
  }

  return canvas;
}

/**
 * 1. Xuất mẫu phiếu dạng PNG A4 sắc nét có đủ 4 ô vuông đen định vị.
 */
export async function exportTemplateToPNG(template) {
  const canvas = renderTemplatePrintableCanvas(template, { width: 1414, height: 2000 });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Không thể tạo ảnh PNG từ mẫu phiếu. Vui lòng thử lại.');
  triggerDownload(blob, `${safeName(template.name || template.id)}.png`);
}

/**
 * 2. Xuất mẫu phiếu dạng PDF A4 đúng tỉ lệ 1:1 (210×297 mm) bằng jsPDF ngoại tuyến.
 */
export function exportTemplateToPDF(template) {
  const jsPDFCtor = window.jspdf?.jsPDF;
  if (!jsPDFCtor) {
    throw new Error('Chức năng xuất PDF chưa tải xong. Vui lòng tải lại trang và thử lại.');
  }

  const doc = new jsPDFCtor({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const padX = FID_MARGIN_MM + FID_SIZE_MM / 2; // 14mm
  const padY = FID_MARGIN_MM + FID_SIZE_MM / 2; // 14mm
  const innerW = A4_W_MM - 2 * padX; // 182mm
  const innerH = A4_H_MM - 2 * padY; // 269mm

  // 4 ô vuông đen định vị ở 4 góc
  doc.setFillColor(0, 0, 0);
  doc.rect(FID_MARGIN_MM, FID_MARGIN_MM, FID_SIZE_MM, FID_SIZE_MM, 'F');
  doc.rect(A4_W_MM - FID_MARGIN_MM - FID_SIZE_MM, FID_MARGIN_MM, FID_SIZE_MM, FID_SIZE_MM, 'F');
  doc.rect(FID_MARGIN_MM, A4_H_MM - FID_MARGIN_MM - FID_SIZE_MM, FID_SIZE_MM, FID_SIZE_MM, 'F');
  doc.rect(A4_W_MM - FID_MARGIN_MM - FID_SIZE_MM, A4_H_MM - FID_MARGIN_MM - FID_SIZE_MM, FID_SIZE_MM, FID_SIZE_MM, 'F');

  const layout = generateBubbleCoordinates(template);

  // Giới hạn chiều rộng tiêu đề để tránh chạm khung SBD/Mã đề ở góc trên phải
  let headerMaxMm = innerW * 0.56;
  for (const box of Object.values(layout.sectionBoxes || {})) {
    if (box.y0 < 0.14 && box.x0 > 0.25) {
      headerMaxMm = Math.min(headerMaxMm, Math.max(45, box.x0 * innerW - 8));
    }
  }

  // Tiêu đề phiếu (ASCII chuẩn cho font mặc định của jsPDF)
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text('PHIEU TRA LOI TRAC NGHIEM', padX + 5, padY + 5, { maxWidth: headerMaxMm });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  const asciiTitle = safeName(template.name || template.id).replace(/_/g, ' ');
  doc.text(`Mau phieu: ${asciiTitle} (${template.paperSize || 'A4'})`, padX + 5, padY + 10, { maxWidth: headerMaxMm });
  doc.text('Ho va ten: .....................................  Lop: ..........', padX + 5, padY + 15, { maxWidth: headerMaxMm });

  // Vẽ khung vùng
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.25);
  for (const [secKey, box] of Object.entries(layout.sectionBoxes || {})) {
    const bx = padX + box.x0 * innerW;
    const by = padY + box.y0 * innerH;
    const bw = (box.x1 - box.x0) * innerW;
    const bh = (box.y1 - box.y0) * innerH;
    doc.rect(bx, by, bw, bh, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(15, 23, 42);
    const pdfLabel = SECTION_LABELS_ASCII[secKey] || secKey.toUpperCase();
    doc.text(pdfLabel, bx + 1, Math.max(padY + 3, by - 1.2));
  }

  // Vẽ từng ô tròn vector đúng tỉ lệ mm
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.32);
  const drawnQ = new Set();

  for (const b of layout.bubbles) {
    const cx = padX + b.x * innerW;
    const cy = padY + b.y * innerH;
    const r = Math.max(1.1, b.r * innerW);
    doc.circle(cx, cy, r, 'S');

    const lbl = String(b.value || '').replace('Đ', 'D');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(Math.max(5.5, r * 3.1));
    doc.setTextColor(100, 116, 139);
    doc.text(lbl, cx, cy + r * 0.35, { align: 'center' });

    if (b.section === 'part1' && b.value === 'A' && !drawnQ.has(b.question)) {
      drawnQ.add(b.question);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.5);
      doc.setTextColor(15, 23, 42);
      doc.text(String(b.question), cx - r * 1.6, cy + r * 0.35, { align: 'right' });
    }
  }

  doc.save(`${safeName(template.name || template.id)}.pdf`);
}

/**
 * 3. Xuất mẫu phiếu dạng Word (.docx) A4 đúng tỉ lệ có đủ 4 ô vuông đen định vị (docx ngoại tuyến).
 */
export async function exportTemplateToDOCX(template) {
  const docxLib = window.docx;
  if (!docxLib || !docxLib.Document || !docxLib.Packer) {
    throw new Error('Chức năng xuất Word (.docx) chưa tải xong. Vui lòng tải lại trang và thử lại.');
  }

  // Ô tròn và ô đen là ảnh nền cố định, phần đầu phiếu là chữ Word sửa được
  const canvas = renderTemplatePrintableCanvas(template, { width: 1414, height: 2000, header: false });
  const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const imgBytes = new Uint8Array(await pngBlob.arrayBuffer());

  const { Document, Packer, Paragraph, ImageRun, TextRun } = docxLib;
  // Bề rộng chữ dừng trước ô SBD / mã đề
  let limit = 0.93;
  const layout = generateBubbleCoordinates(template);
  const inner = 1 - 2 * (FID_MARGIN_MM + FID_SIZE_MM / 2) / A4_W_MM;
  for (const box of Object.values(layout.sectionBoxes || {})) {
    if (box.y0 < 0.14 && box.x0 > 0.25) limit = Math.min(limit, (1 - inner) / 2 + box.x0 * inner);
  }
  const twips = (mm) => Math.round(mm * 56.69);
  const floating = {
    horizontalPosition: { relative: 'page', offset: 0 },
    verticalPosition: { relative: 'page', offset: 0 },
    behindDocument: true,
    allowOverlap: true
  };

  const paragraphs = headerLines().map((line, i) => new Paragraph({
    spacing: { before: 0, after: 40 },
    children: [
      ...(i === 0 ? [new ImageRun({ type: 'png', data: imgBytes, transformation: { width: 793, height: 1122 }, floating })] : []),
      new TextRun({ text: line, bold: i < 2, size: i === 1 ? 28 : 19, font: 'Times New Roman' })
    ]
  }));

  const doc = new Document({
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: twips(16), left: twips(25), right: twips(A4_W_MM * (1 - limit) + 3), bottom: twips(10) }
        }
      },
      children: paragraphs
    }]
  });

  const blob = await Packer.toBlob(doc);
  triggerDownload(blob, `${safeName(template.name || template.id)}.docx`);
}

/**
 * 4. Xuất tệp JSON mẫu phiếu chuẩn để nhập lại chính xác 100%.
 */
export function exportTemplateToJSON(template) {
  const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
  triggerDownload(blob, `${safeName(template.id || template.name)}.json`);
}

/**
 * 5. Đóng dấu bổ sung 4 ô vuông đen định vị vào ảnh/mẫu tải ngoài bị thiếu góc
 *    và xuất PDF hoặc PNG A4 sẵn sàng in.
 */
export function createStampedFiducialCanvas(sourceImgOrCanvas, { width = 1414, height = 2000 } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  const padX = Math.round((FID_MARGIN_MM + FID_SIZE_MM / 2) / A4_W_MM * width);
  const padY = Math.round((FID_MARGIN_MM + FID_SIZE_MM / 2) / A4_H_MM * height);
  const fidW = Math.round((FID_SIZE_MM / A4_W_MM) * width);
  const fidH = Math.round((FID_SIZE_MM / A4_H_MM) * height);

  // Vẽ ảnh phiếu gốc lọt vào khung giữa 4 dấu định vị
  ctx.drawImage(sourceImgOrCanvas, padX, padY, width - 2 * padX, height - 2 * padY);

  // Đóng dấu 4 ô vuông đen định vị sắc nét ở 4 góc
  ctx.fillStyle = '#000000';
  [
    [padX - fidW / 2, padY - fidH / 2],
    [width - padX - fidW / 2, padY - fidH / 2],
    [padX - fidW / 2, height - padY - fidH / 2],
    [width - padX - fidW / 2, height - padY - fidH / 2]
  ].forEach(([fx, fy]) => {
    ctx.fillRect(Math.round(fx), Math.round(fy), fidW, fidH);
  });

  return canvas;
}

export function exportStampedFiducialPDF(sourceImgOrCanvas, title = 'mau-phieu-co-dinh-vi') {
  const jsPDFCtor = window.jspdf?.jsPDF;
  if (!jsPDFCtor) {
    throw new Error('Chức năng xuất PDF chưa tải xong. Vui lòng tải lại trang và thử lại.');
  }
  const stamped = createStampedFiducialCanvas(sourceImgOrCanvas, { width: 1414, height: 2000 });
  const dataUrl = stamped.toDataURL('image/jpeg', 0.94);
  const doc = new jsPDFCtor({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.addImage(dataUrl, 'JPEG', 0, 0, A4_W_MM, A4_H_MM);
  doc.save(`${safeName(title)}_4_goc_dinh_vi.pdf`);
}

export async function exportStampedFiducialPNG(sourceImgOrCanvas, title = 'mau-phieu-co-dinh-vi') {
  const stamped = createStampedFiducialCanvas(sourceImgOrCanvas, { width: 1414, height: 2000 });
  const blob = await new Promise((resolve) => stamped.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Không thể tạo ảnh PNG có dấu định vị góc. Vui lòng thử lại.');
  triggerDownload(blob, `${safeName(title)}_4_goc_dinh_vi.png`);
}

/**
 * 6. Đọc tệp PDF (1 hoặc nhiều trang) bằng pdf.js ngoại tuyến và kết xuất trang bất kỳ ra Canvas/Image.
 */
export async function loadPdfForTemplateImport(file) {
  const pdfjsLib = window.pdfjsLib;
  if (!pdfjsLib) {
    throw new Error('Chức năng đọc tệp PDF chưa tải xong. Vui lòng tải lại trang và thử lại.');
  }
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.js';
  }
  const buf = await file.arrayBuffer();
  const pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;

  return {
    numPages: pdfDoc.numPages,
    async renderPageToImage(pageNum = 1, targetWidth = 1414) {
      const page = await pdfDoc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.max(1.5, targetWidth / baseViewport.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;

      const dataUrl = canvas.toDataURL('image/png');
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = dataUrl;
      });
      return { canvas, img, dataUrl };
    }
  };
}
