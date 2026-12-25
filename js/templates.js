/**
 * js/templates.js
 * Cấu hình tọa độ chuẩn hóa (0.0 đến 1.0) cho 7 mẫu phiếu OMR chuẩn (3 mẫu gốc + 4 mẫu mở rộng)
 * + Hỗ trợ mẫu phiếu tùy chỉnh (Template Builder) & tinh chỉnh căn khớp (Debug Grid calibration) lưu trong localStorage.
 */

const CUSTOM_TEMPLATES_KEY = 'omr_custom_templates_v1';
const CALIBRATIONS_KEY = 'omr_template_calibrations_v1';

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v.toFixed(5))));

export const DEFAULT_SECTION_CALIBRATION = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1
};

const STANDARD_FIDUCIALS = [
  { id: 'tl', x: 0.0, y: 0.0 },
  { id: 'tr', x: 1.0, y: 0.0 },
  { id: 'bl', x: 0.0, y: 1.0 },
  { id: 'br', x: 1.0, y: 1.0 }
];

// Toạ độ đo từ phiếu Bộ GD&ĐT thật, chuẩn hoá theo 4 ô đen ngoài cùng
const G = {"sbd":[[0.7632,0.0791],[0.8729,0.0787],[0.87,0.2695],[0.7623,0.2697]],"code":[[0.9262,0.0757],[0.971,0.0756],[0.966,0.2684],[0.923,0.2683]],"p1":[[[0.0964,0.3739],[0.2335,0.374],[0.2322,0.521],[0.0955,0.5207]],[[0.3259,0.3735],[0.466,0.3736],[0.4647,0.5208],[0.3259,0.5211]],[[0.557,0.3731],[0.6967,0.372],[0.6964,0.5201],[0.5563,0.521]],[[0.7897,0.3715],[0.9274,0.37],[0.928,0.5177],[0.7899,0.5197]]],"p2":[[[0.093,0.609],[0.1385,0.6097],[0.1389,0.6578],[0.0927,0.6572]],[[0.1864,0.6098],[0.2311,0.6093],[0.2314,0.6575],[0.1852,0.6574]],[[0.3246,0.6095],[0.3719,0.6096],[0.3713,0.6579],[0.3249,0.6578]],[[0.4175,0.6098],[0.4648,0.6093],[0.4649,0.6576],[0.4177,0.6575]],[[0.5562,0.609],[0.6036,0.6085],[0.6027,0.6569],[0.5562,0.6568]],[[0.6502,0.6081],[0.6977,0.6076],[0.6976,0.656],[0.6501,0.6559]],[[0.7902,0.6061],[0.8361,0.6057],[0.8367,0.6542],[0.79,0.6546]],[[0.8821,0.6047],[0.9289,0.6042],[0.9294,0.6527],[0.8818,0.6532]]],"p3":[[[0.0831,0.7539],[0.1786,0.7536],[0.1761,0.9414],[0.081,0.9415]],[[0.2321,0.7526],[0.3279,0.7523],[0.3273,0.9403],[0.2319,0.9404]],[[0.3808,0.7513],[0.4767,0.751],[0.4771,0.9392],[0.3815,0.9394]],[[0.5281,0.75],[0.6242,0.7498],[0.6257,0.9382],[0.5299,0.9383]],[[0.6782,0.7488],[0.7746,0.7485],[0.7763,0.9371],[0.6802,0.9372]],[[0.827,0.7475],[0.9236,0.7472],[0.9255,0.936],[0.8293,0.9362]]]};

// Lưới ô tròn nội suy từ 4 ô ở góc: [trên-trái, trên-phải, dưới-phải, dưới-trái]
const at = ([a, b, c, d], u, v) => [0, 1].map((i) => Number(((a[i] * (1 - u) + b[i] * u) * (1 - v) + (d[i] * (1 - u) + c[i] * u) * v).toFixed(4)));
const rectGrid = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

// Bản nắn thẳng dùng để in: khung vuông góc, các khung cùng một phần ngang hàng nhau
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const straighten = (list) => {
  const y0 = mean(list.flatMap(([a, b]) => [a[1], b[1]]));
  const y1 = mean(list.flatMap(([, , c, d]) => [c[1], d[1]]));
  return list.map(([a, b, c, d]) => rectGrid((a[0] + d[0]) / 2, (b[0] + c[0]) / 2, y0, y1));
};
const [sbdGrid, codeGrid] = straighten([G.sbd, G.code]);
const FLAT = { sbd: sbdGrid, code: codeGrid, p1: straighten(G.p1), p2: straighten(G.p2), p3: straighten(G.p3) };

/**
 * Dựng một mẫu phiếu. Mọi mẫu dùng chung bố cục phần đầu (SBD, mã đề) của phiếu Bộ GD.
 * p1: số câu ABCD, cols x perBlock: số khung và số câu mỗi khung; p2, p3: số câu.
 */
function buildSheet({ id, name, shortName, description, p1, cols, perBlock, p2 = 0, p3 = 0, sbdCols = 6, codeCols = 3, compact = false, paperSize = 'A4', layoutVersion = 2, photo = false }) {
  // photo: giữ toạ độ đo từ phiếu in sẵn của trường để chấm; còn lại dùng bản nắn thẳng
  const L = photo ? G : FLAT;
  const bubbles = [];
  const add = (section, question, subItem, value, grid, u, v) => {
    const [x, y] = at(grid, u, v);
    bubbles.push({ section, question, subItem, value, x, y, r: 0.0092 });
  };
  // Cột SBD / mã đề được canh sát bên phải như phiếu thật
  for (const [sec, base, full, n] of [['sbd', L.sbd, 6, sbdCols], ['examCode', L.code, 3, codeCols]]) {
    const grid = [at(base, (full - n) / (full - 1), 0), base[1], base[2], at(base, (full - n) / (full - 1), 1)];
    for (let c = 0; c < n; c++) for (let d = 0; d < 10; d++) add(sec, null, c, String(d), grid, c / (n - 1), d / 9);
  }

  // Phần I: phiếu 40 câu lấy đúng toạ độ phiếu thật, các số câu khác chia khung đều
  const real = p1 === 40 && cols === 4;
  const slot = Math.min(0.235, 0.94 / cols);
  const step = Math.min(0.044, (slot - 0.08) / 3);
  const pitch = Math.min(0.022, 0.59 / Math.max(1, perBlock - 1));
  const start = (1 - slot * cols) / 2 + (slot - 3 * step - 0.053) / 2 + 0.037;
  for (let q = 0; q < p1; q++) {
    const block = Math.floor(q / perBlock);
    const x = start + block * slot;
    const grid = real ? L.p1[block] : rectGrid(x, x + 3 * step, 0.375, 0.375 + pitch * (perBlock - 1));
    const rows = real ? 10 : perBlock;
    ['A', 'B', 'C', 'D'].forEach((val, o) => add('part1', q + 1, null, val, grid, o / 3, (q % perBlock) / Math.max(1, rows - 1)));
  }

  // Ít câu hơn phiếu 3 phần đầy đủ thì canh giữa trang
  const centered = (list, n) => {
    const used = list.slice(0, n);
    if (!n || n === list.length) return used;
    const xs = used.flat().map(([x]) => x);
    const dx = 0.5 - (Math.min(...xs) + Math.max(...xs)) / 2;
    return used.map((grid) => grid.map(([x, y]) => [x + dx, y]));
  };

  centered(L.p2, p2).forEach((grid, q) => {
    ['a', 'b', 'c', 'd'].forEach((sub, row) => ['Đ', 'S'].forEach((val, o) => add('part2', q + 1, sub, val, grid, o, row / 3)));
  });
  centered(L.p3, p3).forEach((grid, q) => {
    ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach((val, row) => {
      const used = val === '-' ? [0] : val === ',' ? [1, 2] : [0, 1, 2, 3];
      used.forEach((c) => add('part3', q + 1, c, val, grid, c / 3, row / 11));
    });
  });

  const sections = {
    sbd: { label: 'Số báo danh', cols: sbdCols },
    examCode: { label: 'Mã đề thi', cols: codeCols },
    part1: { label: 'Phần I', totalQuestions: p1 }
  };
  if (p2) sections.part2 = { label: 'Phần II', totalQuestions: p2 };
  if (p3) sections.part3 = { label: 'Phần III', totalQuestions: p3, colsPerQuestion: 4 };

  BUILTIN_TEMPLATES[id] = {
    id,
    name,
    shortName,
    description,
    paperSize,
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: p1, part2: p2, part3: p3 },
    sheet: { perBlock, compact },
    layoutVersion,
    sections,
    customBubbles: bubbles
  };
}

export const BUILTIN_TEMPLATES = {};

const three = { p1: 40, cols: 4, perBlock: 10, p2: 8, p3: 6 };
const abcd = (n, cols, perBlock, extra = {}) => ({
  id: `mcq_${n}_abcd`, name: `Mẫu phiếu ${n} câu ABCD`, shortName: `${n} câu ABCD`,
  description: `SBD 6 cột, Mã đề 3 cột • ${n} câu trắc nghiệm ABCD`, p1: n, cols, perBlock, ...extra
});

[
  { id: 'thpt_2025_3_phan', name: 'Mẫu phiếu THPT 2025 (3 phần)', shortName: 'THPT 2025 (3P)', description: 'SBD 6 cột, Mã đề 3 cột • P.I: 40 câu ABCD • P.II: 8 câu Đúng/Sai • P.III: 6 câu trả lời ngắn', ...three },
  { id: 'thcs_2025_mixed', name: 'Mẫu phiếu kiểm tra định kỳ 2025 (THCS / Giữa kỳ)', shortName: 'THCS 2025 (3P)', description: 'SBD 6 cột, Mã đề 3 cột • P.I: 28 câu ABCD • P.II: 4 câu Đúng/Sai • P.III: 4 câu trả lời ngắn', p1: 28, cols: 4, perBlock: 7, p2: 4, p3: 4 },
  { ...abcd(40, 4, 10), id: 'mcq_40_standard', name: 'Mẫu phiếu 40 câu ABCD truyền thống' },
  { ...abcd(50, 5, 10), id: 'mcq_50_standard', name: 'Mẫu phiếu 50 câu ABCD tiêu chuẩn' },
  { ...abcd(60, 4, 15), id: 'mcq_60_english', name: 'Mẫu phiếu 60 câu ABCD (Tiếng Anh / Ngoại ngữ)', shortName: '60 câu Tiếng Anh' },
  { ...abcd(20, 2, 10, { compact: true, paperSize: 'A5' }), id: 'quiz_20_compact', name: 'Mẫu phiếu 20 câu nhanh (15 phút)', shortName: '20 câu nhanh' },
  { ...abcd(10, 1, 10, { compact: true, paperSize: 'A5', sbdCols: 4, codeCols: 2 }), id: 'quiz_10_mini', name: 'Mẫu phiếu kiểm tra nhanh 10 câu (15 phút)', shortName: '10 câu nhanh', description: 'SBD 4 cột, Mã đề 2 cột • 10 câu trắc nghiệm ABCD' },
  abcd(15, 3, 5, { compact: true }),
  abcd(25, 3, 10, { compact: true }),
  abcd(30, 3, 10, { compact: true }),
  abcd(45, 3, 15),
  abcd(80, 4, 20),
  abcd(100, 4, 25),
  abcd(120, 4, 30),
  // Giữ layoutVersion 1: toạ độ mẫu Bộ GD không đổi so với bản trước
  { id: 'bgd_3_phan', name: 'Mẫu phiếu Bộ GD&ĐT 3 phần (40 - 8 - 6)', shortName: 'Phiếu Bộ GD 3 phần', description: 'Mẫu phiếu in chuẩn Bộ GD&ĐT: SBD 6 cột, Mã đề 3 cột • P.I: 40 câu ABCD • P.II: 8 câu Đúng/Sai • P.III: 6 câu trả lời ngắn', ...three, layoutVersion: 1, photo: true }
].forEach(buildSheet);

// Toạ độ đo từ phiếu in sẵn QM 2025 - A4 thật (gốc 12-4-6, tương thích cả bản rút gọn 12-2-4), chuẩn hoá theo 4 ô định vị ngoài cùng
const QM_2025_A4 = {
  sbd: rectGrid(0.7570, 0.8555, 0.0930, 0.2720),
  code: rectGrid(0.9200, 0.9620, 0.0965, 0.2750),
  p1: [
    rectGrid(0.0640, 0.2180, 0.3670, 0.5187),
    rectGrid(0.3120, 0.4660, 0.3670, 0.3833)
  ],
  p2: [
    rectGrid(0.0610, 0.1125, 0.6198, 0.6715),
    rectGrid(0.1645, 0.2155, 0.6198, 0.6715),
    rectGrid(0.3090, 0.3610, 0.6198, 0.6715),
    rectGrid(0.4130, 0.4650, 0.6198, 0.6715)
  ],
  p3: [
    rectGrid(0.0600, 0.1325, 0.7753, 0.9646),
    rectGrid(0.2248, 0.2978, 0.7753, 0.9646),
    rectGrid(0.3908, 0.4635, 0.7753, 0.9646),
    rectGrid(0.5568, 0.6292, 0.7753, 0.9646),
    rectGrid(0.7250, 0.7975, 0.7753, 0.9646),
    rectGrid(0.8910, 0.9640, 0.7753, 0.9646)
  ]
};

function buildQm2025A4() {
  const bubbles = [];
  const add = (section, question, subItem, value, grid, u, v) => {
    const [x, y] = at(grid, u, v);
    bubbles.push({ section, question, subItem, value, x, y, r: 0.0092 });
  };
  for (let c = 0; c < 6; c++) for (let d = 0; d < 10; d++) add('sbd', null, c, String(d), QM_2025_A4.sbd, c / 5, d / 9);
  for (let c = 0; c < 3; c++) for (let d = 0; d < 10; d++) add('examCode', null, c, String(d), QM_2025_A4.code, c / 2, d / 9);
  for (let q = 0; q < 10; q++) {
    ['A', 'B', 'C', 'D'].forEach((val, o) => add('part1', q + 1, null, val, QM_2025_A4.p1[0], o / 3, q / 9));
  }
  for (let q = 0; q < 2; q++) {
    ['A', 'B', 'C', 'D'].forEach((val, o) => add('part1', 11 + q, null, val, QM_2025_A4.p1[1], o / 3, q));
  }
  QM_2025_A4.p2.forEach((grid, q) => {
    ['a', 'b', 'c', 'd'].forEach((sub, row) => ['Đ', 'S'].forEach((val, o) => add('part2', q + 1, sub, val, grid, o, row / 3)));
  });
  QM_2025_A4.p3.forEach((grid, q) => {
    ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach((val, row) => {
      const used = val === '-' ? [0] : val === ',' ? [1, 2] : [0, 1, 2, 3];
      used.forEach((c) => add('part3', q + 1, c, val, grid, c / 3, row / 11));
    });
  });

  BUILTIN_TEMPLATES.qm_2025_a4 = {
    id: 'qm_2025_a4',
    name: 'Mẫu phiếu QM 2025 - A4 (12 - 4 - 6)',
    shortName: 'QM 2025 - A4',
    description: 'Phiếu in sẵn QM 2025 - A4 (dùng được cho cả bản 12-4-6 gốc và bản 12-2-4): SBD 6 cột, Mã đề 3 cột • P.I: 12 câu ABCD • P.II: 4 câu Đúng/Sai • P.III: 6 câu trả lời ngắn',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 12, part2: 4, part3: 6 },
    sheet: { perBlock: 10, compact: false },
    layoutVersion: 1,
    sections: {
      sbd: { label: 'Số báo danh', cols: 6 },
      examCode: { label: 'Mã đề thi', cols: 3 },
      part1: { label: 'Phần I', totalQuestions: 12 },
      part2: { label: 'Phần II', totalQuestions: 4 },
      part3: { label: 'Phần III', totalQuestions: 6, colsPerQuestion: 4 }
    },
    customBubbles: bubbles
  };
}
buildQm2025A4();

// Phiếu Lịch sử trường Lê Anh Xuân: không có ô định vị đen, canh theo khung 2 bảng trắc nghiệm.
// Toạ độ tính theo cả tờ giấy (0..1); SBD và mã đề viết tay nên không đọc tự động.
const LAX = {
  tables: [[0.1075, 0.2475], [0.9168, 0.2419], [0.9096, 0.761], [0.1003, 0.7717]],
  p1: [[[0.2279,0.2949],[0.4736,0.2942],[0.47,0.5262],[0.2262,0.5277]],[[0.6299,0.2935],[0.8739,0.2902],[0.8687,0.5218],[0.6277,0.525]]],
  p2: [[[0.2055,0.6525],[0.2747,0.6514],[0.2733,0.7512],[0.2047,0.7533]],[[0.4105,0.6499],[0.4758,0.6496],[0.4748,0.7468],[0.4089,0.748]],[[0.6084,0.6482],[0.6745,0.6471],[0.6728,0.7447],[0.6073,0.7451]],[[0.8087,0.6448],[0.8755,0.6445],[0.8741,0.7435],[0.8067,0.7439]]]
};

function buildLaxSheet() {
  const bubbles = [];
  const add = (section, question, subItem, value, grid, u, v) => {
    const [x, y] = at(grid, u, v);
    bubbles.push({ section, question, subItem, value, x, y, r: 0.0085 });
  };
  for (let q = 0; q < 16; q++) {
    ['A', 'B', 'C', 'D'].forEach((val, o) => add('part1', q + 1, null, val, LAX.p1[q < 8 ? 0 : 1], o / 3, (q % 8) / 7));
  }
  LAX.p2.forEach((grid, q) => {
    ['a', 'b', 'c', 'd'].forEach((sub, row) => ['Đ', 'S'].forEach((val, o) => add('part2', q + 1, sub, val, grid, o, row / 3)));
  });

  BUILTIN_TEMPLATES.lax_16_4 = {
    id: 'lax_16_4',
    name: 'Phiếu THCS&THPT Lê Anh Xuân (16 ABCD - 4 Đúng/Sai)',
    shortName: 'Lê Anh Xuân 16-4',
    description: 'P.I: 16 câu ABCD • P.II: 4 câu Đúng/Sai • Tự luận, SBD, mã đề chấm/nhập tay. Không cần ô định vị đen',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'table_frames',
    tableCorners: LAX.tables,
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 16, part2: 4, part3: 0 },
    sheet: { perBlock: 8, compact: false },
    layoutVersion: 1,
    sections: {
      part1: { label: 'Phần I', totalQuestions: 16 },
      part2: { label: 'Phần II', totalQuestions: 4 }
    },
    customBubbles: bubbles
  };
}
buildLaxSheet();

export const TEMPLATES = { ...BUILTIN_TEMPLATES };

function safeReadStorage(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteStorage(key, value) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('Không thể lưu vào localStorage:', err);
  }
}

/**
 * Lấy toàn bộ mẫu phiếu tùy chỉnh do người dùng tạo/nhập
 */
export function getCustomTemplates() {
  return safeReadStorage(CUSTOM_TEMPLATES_KEY, {});
}

/**
 * Lưu 1 mẫu phiếu tùy chỉnh vào localStorage
 */
export function saveCustomTemplate(templateObj) {
  if (!templateObj?.id || !templateObj?.sections) {
    throw new Error('Tệp JSON mẫu phiếu không đúng định dạng (thiếu mã định danh hoặc danh sách vùng). Vui lòng kiểm tra lại tệp xuất từ ứng dụng.');
  }
  const all = getCustomTemplates();
  all[templateObj.id] = { ...templateObj, isCustom: true };
  safeWriteStorage(CUSTOM_TEMPLATES_KEY, all);
  TEMPLATES[templateObj.id] = all[templateObj.id];
  return all[templateObj.id];
}

/**
 * Xóa mẫu phiếu tùy chỉnh
 */
export function deleteCustomTemplate(templateId) {
  const all = getCustomTemplates();
  if (!all[templateId]) return false;
  delete all[templateId];
  safeWriteStorage(CUSTOM_TEMPLATES_KEY, all);
  delete TEMPLATES[templateId];
  return true;
}

/**
 * Lấy & lưu hiệu chỉnh Debug Grid (offsetX, offsetY, scaleX, scaleY) cho từng vùng của template
 */
export function getAllCalibrations() {
  return safeReadStorage(CALIBRATIONS_KEY, {});
}

// Mẫu đổi bố cục dùng khóa mới để không áp tinh chỉnh căn khớp của bố cục cũ
function calibrationKey(templateId) {
  const v = BUILTIN_TEMPLATES[templateId]?.layoutVersion || 1;
  return v > 1 ? `${templateId}@${v}` : templateId;
}

export function getTemplateCalibration(templateId) {
  const all = getAllCalibrations();
  return all[calibrationKey(templateId)] || {};
}

export function saveTemplateCalibration(templateId, sectionCalibrations) {
  const all = getAllCalibrations();
  all[calibrationKey(templateId)] = sectionCalibrations;
  safeWriteStorage(CALIBRATIONS_KEY, all);
}

export function resetTemplateCalibration(templateId) {
  const all = getAllCalibrations();
  delete all[calibrationKey(templateId)];
  safeWriteStorage(CALIBRATIONS_KEY, all);
}

export function importTemplatesAndCalibrations(customTemplatesObj, calibrationsObj) {
  if (customTemplatesObj && typeof customTemplatesObj === 'object') {
    const merged = { ...getCustomTemplates(), ...customTemplatesObj };
    safeWriteStorage(CUSTOM_TEMPLATES_KEY, merged);
    Object.assign(TEMPLATES, merged);
  }
  if (calibrationsObj && typeof calibrationsObj === 'object') {
    const mergedCal = { ...getAllCalibrations(), ...calibrationsObj };
    safeWriteStorage(CALIBRATIONS_KEY, mergedCal);
  }
}

export function getTemplate(templateId) {
  const custom = getCustomTemplates();
  return custom[templateId] || BUILTIN_TEMPLATES[templateId] || BUILTIN_TEMPLATES.thpt_2025_3_phan;
}

export function getTemplateList() {
  const custom = getCustomTemplates();
  return [...Object.values(BUILTIN_TEMPLATES), ...Object.values(custom)];
}

/**
 * Sinh toàn bộ danh sách tọa độ tâm ô tô chuẩn hóa [0.0..1.0] + khung bao từng vùng (sectionBoxes).
 * Tự động áp dụng tinh chỉnh Debug Grid (offsetX, offsetY, scaleX, scaleY) quanh tâm mỗi vùng.
 *
 * @param {object|string} templateOrId
 * @param {Record<string, {offsetX:number, offsetY:number, scaleX:number, scaleY:number}>|null} calibrationOverride
 */
export function generateBubbleCoordinates(templateOrId, calibrationOverride = null) {
  const template = typeof templateOrId === 'string' ? getTemplate(templateOrId) : templateOrId;
  if (!template || !template.sections) {
    throw new Error('Dữ liệu mẫu phiếu không hợp lệ. Vui lòng chọn hoặc nhập lại mẫu phiếu chuẩn.');
  }

  const calMap = calibrationOverride || getTemplateCalibration(template.id) || {};
  const rawBySection = {};

  const addRaw = (bubble) => {
    if (!rawBySection[bubble.section]) rawBySection[bubble.section] = [];
    rawBySection[bubble.section].push(bubble);
  };

  const linspace = (start, end, count, index) => {
    if (count <= 1) return start;
    return start + ((end - start) * index) / (count - 1);
  };

  if (Array.isArray(template.customBubbles) && template.customBubbles.length > 0) {
    for (const b of template.customBubbles) {
      if (!b || !b.section) continue;
      addRaw({
        id: b.id || `${b.section}_${b.question ?? 'n'}_${b.subItem ?? 'n'}_${b.value ?? ''}`,
        section: b.section,
        question: b.question ?? null,
        subItem: b.subItem ?? null,
        value: b.value ?? '',
        x: Number(b.x),
        y: Number(b.y),
        r: Number(b.r) || 0.0082
      });
    }
  } else {
  for (const [sectionKey, cfg] of Object.entries(template.sections)) {
    if (!cfg) continue;

    if (cfg.type === 'grid_digits' || cfg.type === 'vertical_digits') {
      const rows = cfg.rows || ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      for (let col = 0; col < cfg.cols; col++) {
        const x = linspace(cfg.xStart, cfg.xEnd, cfg.cols, col);
        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const y = linspace(cfg.yStart, cfg.yEnd, rows.length, rIdx);
          addRaw({
            id: `${sectionKey}_c${col}_${rows[rIdx]}`,
            section: sectionKey,
            question: null,
            subItem: col,
            value: rows[rIdx],
            x,
            y,
            r: cfg.radius || 0.0085
          });
        }
      }
      continue;
    }

    if (cfg.type === 'mcq' || cfg.type === 'mcq_grid') {
      const options = cfg.options || ['A', 'B', 'C', 'D'];
      for (const block of cfg.blocks || []) {
        for (let qOffset = 0; qOffset < block.count; qOffset++) {
          const qNum = block.startQuestion + qOffset;
          const y = linspace(block.yStart, block.yEnd, block.count, qOffset);
          for (let oIdx = 0; oIdx < options.length; oIdx++) {
            const x = linspace(block.xStart, block.xEnd, options.length, oIdx);
            addRaw({
              id: `${sectionKey}_q${qNum}_${options[oIdx]}`,
              section: sectionKey,
              question: qNum,
              subItem: null,
              value: options[oIdx],
              x,
              y,
              r: cfg.radius || 0.0085
            });
          }
        }
      }
      continue;
    }

    if (cfg.type === 'true_false' || cfg.type === 'true_false_cluster') {
      const subItems = cfg.subItems || ['a', 'b', 'c', 'd'];
      for (const block of cfg.blocks || []) {
        for (let sIdx = 0; sIdx < subItems.length; sIdx++) {
          const sub = subItems[sIdx];
          const y = linspace(block.yStart, block.yEnd, subItems.length, sIdx);
          addRaw({
            id: `${sectionKey}_q${block.question}_${sub}_D`,
            section: sectionKey,
            question: block.question,
            subItem: sub,
            value: 'Đ',
            x: block.xTrue,
            y,
            r: cfg.radius || 0.0082
          });
          addRaw({
            id: `${sectionKey}_q${block.question}_${sub}_S`,
            section: sectionKey,
            question: block.question,
            subItem: sub,
            value: 'S',
            x: block.xFalse,
            y,
            r: cfg.radius || 0.0082
          });
        }
      }
      continue;
    }

    if (cfg.type === 'short_answer' || cfg.type === 'short_answer_grid') {
      const rows = cfg.rows || ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
      const colsPerQ = cfg.colsPerQuestion || 4;
      const allCols = Array.from({ length: colsPerQ }, (_, i) => i);

      for (const block of cfg.blocks || []) {
        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const val = rows[rIdx];
          const y = linspace(block.yStart, block.yEnd, rows.length, rIdx);
          const allowedCols = (cfg.rowAllowedCols && cfg.rowAllowedCols[val]) || allCols;
          for (const col of allowedCols) {
            const x = linspace(block.xStart, block.xEnd, colsPerQ, col);
            addRaw({
              id: `${sectionKey}_q${block.question}_c${col}_${val}`,
              section: sectionKey,
              question: block.question,
              subItem: col,
              value: val,
              x,
              y,
              r: cfg.radius || 0.0076
            });
          }
        }
      }
    }
  }
  }

  // Áp dụng calibration (offsetX, offsetY, scaleX, scaleY) quanh tâm từng vùng và tính sectionBoxes
  const bubbles = [];
  const bySection = {};
  const sectionBoxes = {};

  for (const [sec, list] of Object.entries(rawBySection)) {
    if (list.length === 0) continue;
    const minX = Math.min(...list.map((b) => b.x));
    const maxX = Math.max(...list.map((b) => b.x));
    const minY = Math.min(...list.map((b) => b.y));
    const maxY = Math.max(...list.map((b) => b.y));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    const cal = { ...DEFAULT_SECTION_CALIBRATION, ...(calMap[sec] || {}) };
    const transformed = list.map((b) => {
      const nx = clamp01(cx + (b.x - cx) * cal.scaleX + cal.offsetX);
      const ny = clamp01(cy + (b.y - cy) * cal.scaleY + cal.offsetY);
      const nr = Number((b.r * ((cal.scaleX + cal.scaleY) / 2)).toFixed(5));
      return { ...b, x: nx, y: ny, r: nr };
    });

    bySection[sec] = transformed;
    bubbles.push(...transformed);

    const pad = transformed[0].r * 1.45;
    sectionBoxes[sec] = {
      label: template.sections[sec]?.label || sec,
      x0: clamp01(Math.min(...transformed.map((b) => b.x)) - pad),
      y0: clamp01(Math.min(...transformed.map((b) => b.y)) - pad),
      x1: clamp01(Math.max(...transformed.map((b) => b.x)) + pad),
      y1: clamp01(Math.max(...transformed.map((b) => b.y)) + pad)
    };
  }

  return {
    templateId: template.id,
    aspectRatio: template.aspectRatio || 0.707,
    fiducials: (template.fiducials || []).map((f) => ({ ...f })),
    bubbles,
    bySection,
    sectionBoxes
  };
}
