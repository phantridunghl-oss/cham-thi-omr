/**
 * Đọc file đáp án .xlsx / .csv / .docx.
 * Bố cục: cột đầu là số câu, mỗi cột sau là một mã đề (dòng tiêu đề ghi mã đề).
 * Phần I: A-D • Phần II: "ĐSĐS" hoặc từng dòng 1a, 1b... • Phần III: số.
 */
const colIndex = (ref) => [...ref.match(/^[A-Z]+/)[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Đọc mọi trang tính, theo thứ tự trang. */
async function readXlsxSheets(file) {
  if (!window.JSZip) throw new Error('Bộ đọc Excel chưa tải xong. Hãy kết nối mạng rồi mở lại app.');
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const xml = async (path) => {
    const entry = zip.file(path);
    return entry ? new DOMParser().parseFromString(await entry.async('string'), 'application/xml') : null;
  };
  const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const shared = await xml('xl/sharedStrings.xml');
  const strings = shared ? tags(shared, 'si').map((si) => tags(si, 't').map((t) => t.textContent).join('')) : [];
  const paths = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!paths.length) throw new Error('File Excel không có trang tính nào.');
  const rowsOf = async (path) => tags(await xml(path), 'row').map((row) => {
    const cells = [];
    tags(row, 'c').forEach((c, i) => {
      const type = c.getAttribute('t');
      const v = tags(c, type === 'inlineStr' ? 't' : 'v')[0]?.textContent ?? '';
      const ref = c.getAttribute('r');
      // Số thập phân Excel lưu có thể kèm sai số (2.5000000000000001)
      const num = !type && v !== '' ? String(Number(Number(v).toPrecision(12))) : null;
      cells[ref ? colIndex(ref) : i] = type === 's' ? strings[Number(v)] ?? '' : num ?? v;
    });
    return Array.from(cells, (x) => String(x ?? '').trim());
  });
  return Promise.all(paths.map(rowsOf));
}

async function readXlsx(file) {
  return (await readXlsxSheets(file))[0];
}

async function readCsv(file) {
  const text = (await file.text()).replace(/^\uFEFF/, '');
  const head = text.split('\n')[0];
  const sep = head.includes('\t') ? '\t' : head.includes(';') ? ';' : ',';
  // Tách ô có xét dấu ngoặc kép, để số thập phân "63,4" không bị cắt thành hai ô
  const cell = new RegExp(`("(?:[^"]|"")*"|[^${sep}]*)(${sep}|$)`, 'g');
  return text.split(/\r?\n/).map((line) => {
    const out = [];
    for (const m of line.matchAll(cell)) {
      out.push(m[1].replace(/^"|"$/g, '').replace(/""/g, '"').trim());
      if (!m[2]) break;
    }
    return out;
  });
}

/** Trả về { mã đề: { part1, part2, part3 } }. Mã '' nghĩa là file không ghi mã đề. */
export function parseKeyRows(rows, max) {
  const codeOf = (cell) => String(cell || '').match(/^(?:mã\s*đề|đề)?\s*(\d{3,4})$/i)?.[1];
  const headerAt = rows.findIndex((r) => r.slice(1).some(codeOf));
  const columns = headerAt >= 0
    ? rows[headerAt].map((cell, i) => ({ i, code: i ? codeOf(cell) : null })).filter((c) => c.code)
    : [{ i: 1, code: '' }];
  const out = {};
  for (const { i, code } of columns) {
    const key = { part1: {}, part2: {}, part3: {} };
    let part = 0;
    const seen = { 2: 0, 3: 0 };
    for (const row of rows.slice(headerAt + 1)) {
      const label = String(row[0] || '');
      const title = row.join(' ');
      if (/phần\s*(iii|3)(?![\w])/i.test(title)) { part = 3; continue; }
      if (/phần\s*(ii|2)(?![\w])/i.test(title)) { part = 2; continue; }
      if (/phần\s*(i|1)(?![\w])/i.test(title)) { part = 1; continue; }
      const m = label.match(/(\d+)\s*([a-d])?\s*\)?$/i);
      const value = String(row[i] || '').replace(/\s+/g, '');
      if (!m || !value) continue;
      const q = Number(m[1]);
      const sub = m[2]?.toLowerCase();
      const up = value.toUpperCase();
      const tf = up.replace(/[,;/|-]/g, '').replace(/D/g, 'Đ');
      if (sub) {
        const v = /^(Đ|D|ĐÚNG)$/.test(up) ? 'Đ' : /^(S|SAI)$/.test(up) ? 'S' : null;
        if (v && q >= 1 && q <= max.part2) key.part2[q] = { ...key.part2[q], [sub]: v };
      } else if (part !== 3 && /^[ĐS]{4}$/.test(tf)) {
        const n = q <= max.part2 && part !== 0 ? q : ++seen[2];
        if (n <= max.part2) key.part2[n] = { a: tf[0], b: tf[1], c: tf[2], d: tf[3] };
      } else if (part <= 1 && /^[ABCD]$/.test(up)) {
        if (q >= 1 && q <= max.part1) key.part1[q] = up;
      } else if (part !== 2 && /^-?\d+([.,]\d+)?$/.test(value)) {
        const n = q <= max.part3 && part === 3 ? q : ++seen[3];
        if (n <= max.part3) key.part3[n] = value.replace('.', ',');
      }
    }
    if (Object.values(key).some((p) => Object.keys(p).length)) out[code] = key;
  }
  return out;
}

/** Mỗi bảng trong file Word là một mảng dòng. */
async function readDocx(file) {
  if (!window.JSZip) throw new Error('Bộ đọc Word chưa tải xong. Hãy kết nối mạng rồi mở lại app.');
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const entry = zip.file('word/document.xml');
  if (!entry) throw new Error('File Word không hợp lệ.');
  const doc = new DOMParser().parseFromString(await entry.async('string'), 'application/xml');
  const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  return tags(doc, 'tbl').map((tbl) => tags(tbl, 'tr').map((tr) =>
    tags(tr, 'tc').map((tc) => tags(tc, 't').map((t) => t.textContent).join('').trim())));
}

// Bảng kiểu "Đề\câu": mỗi dòng là một mã đề -> xoay lại thành mỗi cột một mã đề
const isCode = (cell) => /^(?:mã\s*đề|đề)?\s*\d{3,4}$/i.test(String(cell || '').trim());
function upright(rows) {
  if (rows.some((r) => r.slice(1).some(isCode)) || !rows.some((r) => isCode(r[0]))) return rows;
  const width = Math.max(...rows.map((r) => r.length));
  return Array.from({ length: width }, (_, i) => rows.map((r) => r[i] || ''));
}

export function mergeTables(tables, max) {
  const out = {};
  for (const rows of tables) {
    for (const [code, key] of Object.entries(parseKeyRows(upright(rows), max))) {
      out[code] ||= { part1: {}, part2: {}, part3: {} };
      for (const part of ['part1', 'part2', 'part3']) Object.assign(out[code][part], key[part]);
    }
  }
  return out;
}

export async function readAnswerKeyFile(file, max) {
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.xls')) throw new Error('File .xls đời cũ chưa đọc được. Hãy lưu lại thành .xlsx.');
  if (name.endsWith('.doc')) throw new Error('File .doc đời cũ chưa đọc được. Hãy lưu lại thành .docx.');
  if (name.endsWith('.docx')) return mergeTables(await readDocx(file), max);
  return mergeTables([name.endsWith('.csv') ? await readCsv(file) : await readXlsx(file)], max);
}

// ============================================================================
// XUẤT FILE ĐÁP ÁN MẪU (.xlsx / .docx / .csv) THEO ĐÚNG CẤU HÌNH KỲ THI HIỆN TẠI
// ============================================================================

function safeFileSlug(name, fallback = 'ky-thi') {
  return String(name || fallback)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase() || fallback;
}

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function colLetter(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Điện thoại mở file chậm, thu hồi sớm sẽ làm file tải về bị hỏng
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * Dựng bảng dòng mẫu theo đúng số câu và mã đề của kỳ thi đang chọn.
 * Nếu kỳ thi đã nhập sẵn một phần đáp án, giữ nguyên vào file để giáo viên sửa/bổ sung thêm mã đề.
 */
export function buildAnswerKeyTemplateRows(exam) {
  const cfg = exam?.scoringConfig || {};
  const p1 = Math.max(0, Number(cfg.part1?.activeCount ?? 12));
  const p2 = Math.max(0, Number(cfg.part2?.activeCount ?? 4));
  const p3 = Math.max(0, Number(cfg.part3?.activeCount ?? 6));
  const existingCodes = Object.keys(exam?.answerKeys || {});
  const codes = [...existingCodes];
  let nextNum = existingCodes.length && /^\d+$/.test(existingCodes[existingCodes.length - 1])
    ? Number(existingCodes[existingCodes.length - 1]) + 1
    : 101;
  while (codes.length < 4) {
    const candidate = String(nextNum++);
    if (!codes.includes(candidate)) codes.push(candidate);
  }

  const rows = [['Câu', ...codes]];
  const keyOf = (code) => exam?.answerKeys?.[code] || {};

  if (p1 > 0) {
    rows.push(['Phần I (điền A, B, C, D)', ...codes.map(() => '')]);
    for (let q = 1; q <= p1; q++) {
      rows.push([String(q), ...codes.map((c) => String(keyOf(c).part1?.[q] || ''))]);
    }
  }
  if (p2 > 0) {
    rows.push(['Phần II (điền ĐSĐS)', ...codes.map(() => '')]);
    for (let q = 1; q <= p2; q++) {
      rows.push([String(q), ...codes.map((c) => {
        const sub = keyOf(c).part2?.[q];
        if (!sub) return '';
        const str = ['a', 'b', 'c', 'd'].map((k) => sub[k] || '').join('');
        return str.length === 4 ? str : '';
      })]);
    }
  }
  if (p3 > 0) {
    rows.push(['Phần III (điền số, VD: -2,5 hoặc 63,4)', ...codes.map(() => '')]);
    for (let q = 1; q <= p3; q++) {
      rows.push([String(q), ...codes.map((c) => String(keyOf(c).part3?.[q] || ''))]);
    }
  }
  return { rows, codes, counts: { p1, p2, p3 } };
}

/** Xuất file Excel mẫu (.xlsx) chuẩn OpenXML để giáo viên điền rồi tải lại lên app. */
export async function exportAnswerKeyTemplateXlsx(exam) {
  if (!window.JSZip) {
    throw new Error('Bộ tạo file Excel (.xlsx) chưa sẵn sàng. Hãy kết nối mạng rồi thử lại hoặc dùng nút Mẫu CSV.');
  }
  const { rows, codes } = buildAnswerKeyTemplateRows(exam);
  const colCount = codes.length + 1;

  const sheetRowsXml = rows.map((row, rIdx) => {
    const rNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const isSection = rIdx > 0 && /^Phần\s+/i.test(String(row[0] || ''));
    const styleId = isHeader ? 1 : isSection ? 2 : 0;
    const cellsXml = row.map((val, cIdx) => {
      const ref = `${colLetter(cIdx)}${rNum}`;
      return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t>${xmlEscape(val)}</t></is></c>`;
    }).join('');
    return `<row r="${rNum}">${cellsXml}</row>`;
  }).join('');

  const colsXml = [
    '<col min="1" max="1" width="36" customWidth="1"/>',
    `<col min="2" max="${colCount}" width="14" customWidth="1"/>`
  ].join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment horizontal="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="left"/></xf>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="DapAn" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const zip = new window.JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/_rels/workbook.xml.rels', wbRelsXml);
  zip.file('xl/styles.xml', stylesXml);
  zip.file('xl/worksheets/sheet1.xml', sheetXml);

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const filename = `mau-dap-an-${safeFileSlug(exam?.name)}.xlsx`;
  downloadBlob(blob, filename);
  return filename;
}

/** Xuất file Word mẫu (.docx) dùng thư viện docx ngoại tuyến sẵn có trong app. */
export async function exportAnswerKeyTemplateDocx(exam) {
  if (!window.docx) {
    throw new Error('Thư viện xuất Word (.docx) chưa sẵn sàng. Vui lòng tải lại trang.');
  }
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ShadingType } = window.docx;
  const { rows } = buildAnswerKeyTemplateRows(exam);

  const tableRows = rows.map((row, rIdx) => {
    const isHeader = rIdx === 0;
    const isSection = rIdx > 0 && /^Phần\s+/i.test(String(row[0] || ''));
    const shading = isHeader
      ? { fill: 'E2E8F0', type: ShadingType.CLEAR, color: 'auto' }
      : isSection
        ? { fill: 'F1F5F9', type: ShadingType.CLEAR, color: 'auto' }
        : undefined;

    return new TableRow({
      tableHeader: isHeader,
      children: row.map((cellText, cIdx) => new TableCell({
        shading,
        children: [
          new Paragraph({
            alignment: cIdx === 0 && isSection ? AlignmentType.LEFT : AlignmentType.CENTER,
            children: [
              new TextRun({
                text: String(cellText ?? ''),
                bold: isHeader || isSection,
                size: 22,
                font: 'Times New Roman'
              })
            ]
          })
        ]
      }))
    });
  });

  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 120 },
          children: [new TextRun({ text: `MẪU BẢNG ĐÁP ÁN — ${exam?.name || 'KỲ THI MỚI'}`, bold: true, size: 28, font: 'Times New Roman' })]
        }),
        new Paragraph({
          spacing: { after: 80 },
          children: [new TextRun({ text: 'Hướng dẫn: Giữ nguyên cột "Câu" và dòng tiêu đề mã đề (có thể thêm cột cho các mã đề khác). Phần I điền A/B/C/D; Phần II điền 4 ký tự ĐSĐS; Phần III điền số (dùng dấu phẩy cho số thập phân, VD: 63,4 hoặc -2,5). Lưu dạng .docx rồi tải lên app.', italics: true, size: 20, font: 'Times New Roman' })]
        }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: tableRows
        })
      ]
    }]
  });

  const blob = await Packer.toBlob(doc);
  const filename = `mau-dap-an-${safeFileSlug(exam?.name)}.docx`;
  downloadBlob(blob, filename);
  return filename;
}

/** Xuất file CSV mẫu (.csv, UTF-8 BOM) hoạt động 100% ngoại tuyến không cần JSZip. */
export function exportAnswerKeyTemplateCsv(exam) {
  const { rows } = buildAnswerKeyTemplateRows(exam);
  const csv = '\uFEFF' + rows.map((row) =>
    row.map((v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')
  ).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const filename = `mau-dap-an-${safeFileSlug(exam?.name)}.csv`;
  downloadBlob(blob, filename);
  return filename;
}

// ============================================================================
// NHẬP & XUẤT FILE MẪU DANH SÁCH THÍ SINH (.xlsx / .docx / .csv)
// ============================================================================

export function parseRosterRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  let sbdCol = 0;
  let nameCol = 1;
  let firstNameCol = -1;
  let classCol = 2;
  let startRow = 0;

  // Tự nhận diện dòng tiêu đề nếu có (kể cả file có cột STT hoặc tách Họ đệm / Tên)
  for (let r = 0; r < Math.min(5, rows.length); r++) {
    const norm = rows[r].map((c) => String(c || '').trim().toLowerCase());
    const idxSbd = norm.findIndex((c) => /^(sbd|số báo danh|so bao danh|mã hs|ma hs)$/.test(c));
    const idxFull = norm.findIndex((c) => /^(họ và tên|ho va ten|họ tên|ho ten|tên học sinh|ten hoc sinh|họ đệm|ho dem)$/.test(c));
    if (idxSbd >= 0 || idxFull >= 0) {
      sbdCol = idxSbd >= 0 ? idxSbd : 0;
      nameCol = idxFull >= 0 ? idxFull : sbdCol + 1;
      const idxTen = norm.findIndex((c, i) => i !== nameCol && /^(tên|ten)$/.test(c));
      if (idxTen >= 0) firstNameCol = idxTen;
      const idxCls = norm.findIndex((c) => /^(lớp|lop|class|đơn vị|don vi)$/.test(c));
      classCol = idxCls >= 0 ? idxCls : (firstNameCol >= 0 ? firstNameCol + 1 : nameCol + 1);
      startRow = r + 1;
      break;
    }
  }

  const out = [];
  for (let r = startRow; r < rows.length; r++) {
    const row = rows[r];
    if (!row || !row.length) continue;
    const sbd = String(row[sbdCol] ?? '').trim();
    if (!sbd || /^(sbd|số báo danh|so bao danh|stt)$/i.test(sbd)) continue;
    const partA = String(row[nameCol] ?? '').trim();
    const partB = firstNameCol >= 0 ? String(row[firstNameCol] ?? '').trim() : '';
    const name = [partA, partB].filter(Boolean).join(' ').trim();
    const className = String(row[classCol] ?? '').trim();
    out.push({ sbd, name: name || '(Chưa rõ tên)', className });
  }
  return out;
}

export async function readRosterFile(file) {
  const name = String(file.name || '').toLowerCase();
  if (name.endsWith('.xls')) throw new Error('File .xls đời cũ chưa đọc được. Hãy lưu lại thành .xlsx.');
  if (name.endsWith('.doc')) throw new Error('File .doc đời cũ chưa đọc được. Hãy lưu lại thành .docx.');
  if (name.endsWith('.docx')) {
    const tables = await readDocx(file);
    return tables.flatMap((t) => parseRosterRows(t));
  }
  if (name.endsWith('.csv')) return parseRosterRows(await readCsv(file));
  // Mỗi lớp thường nằm trên một trang tính riêng nên phải đọc hết
  return (await readXlsxSheets(file)).flatMap((rows) => parseRosterRows(rows));
}

export function buildRosterTemplateRows() {
  return [
    ['SBD', 'Họ và tên', 'Lớp'],
    ['1', 'Nguyễn Văn A', '10A1'],
    ['2', 'Nguyễn Văn B', '10A1'],
    ['1', 'Nguyễn Văn C', '10A2']
  ];
}

export async function exportRosterTemplateXlsx(exam) {
  if (!window.JSZip) {
    throw new Error('Bộ tạo file Excel (.xlsx) chưa sẵn sàng. Hãy kết nối mạng rồi thử lại hoặc dùng nút Mẫu CSV.');
  }
  const [header, ...students] = buildRosterTemplateRows(exam);
  // Mỗi lớp một trang tính, giống danh sách giáo viên vẫn dùng
  const byClass = new Map();
  for (const row of students) {
    const sheet = (String(row[2] || '').replace(/[\\/?*[\]:]/g, '-').slice(0, 31)) || 'DanhSach';
    if (!byClass.has(sheet)) byClass.set(sheet, [header]);
    byClass.get(sheet).push(row);
  }
  const strings = [];
  const index = new Map();
  const str = (value) => {
    const key = String(value ?? '');
    if (!index.has(key)) { index.set(key, strings.length); strings.push(key); }
    return index.get(key);
  };
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const ooxml = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const names = [...byClass.keys()];

  const zip = new window.JSZip();
  [...byClass.values()].forEach((rows, i) => {
    const data = rows.map((row, r) => `<row r="${r + 1}">${row.map((val, c) =>
      `<c r="${colLetter(c)}${r + 1}" t="s" s="${r === 0 ? 1 : c === 1 ? 2 : 3}"><v>${str(val)}</v></c>`).join('')}</row>`).join('');
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `${head}<worksheet xmlns="${main}"><dimension ref="A1:C${rows.length}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="10" customWidth="1"/><col min="2" max="2" width="32" customWidth="1"/><col min="3" max="3" width="10" customWidth="1"/></cols><sheetData>${data}</sheetData></worksheet>`);
  });
  zip.file('xl/sharedStrings.xml', `${head}<sst xmlns="${main}" uniqueCount="${strings.length}">${strings.map((v) => `<si><t>${xmlEscape(v)}</t></si>`).join('')}</sst>`);
  const thin = '<left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/>';
  zip.file('xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="12"/><name val="Times New Roman"/></font><font><b/><sz val="12"/><name val="Times New Roman"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${thin}</border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  zip.file('xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>${names.map((n, i) => `<sheet name="${xmlEscape(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  const link = (id, type, target) => `<Relationship Id="rId${id}" Type="${rel}/${type}" Target="${target}"/>`;
  zip.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${pkg}/relationships">${names.map((_, i) => link(i + 1, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('')}${link(names.length + 1, 'styles', 'styles.xml')}${link(names.length + 2, 'sharedStrings', 'sharedStrings.xml')}</Relationships>`);
  zip.file('_rels/.rels', `${head}<Relationships xmlns="${pkg}/relationships">${link(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`);
  const part = (name, type) => `<Override PartName="/xl/${name}" ContentType="${ooxml}.${type}+xml"/>`;
  zip.file('[Content_Types].xml', `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('workbook.xml', 'sheet.main')}${names.map((_, i) => part(`worksheets/sheet${i + 1}.xml`, 'worksheet')).join('')}${part('styles.xml', 'styles')}${part('sharedStrings.xml', 'sharedStrings')}</Types>`);

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    mimeType: `${ooxml}.sheet`
  });
  const filename = `mau-danh-sach-hs-${safeFileSlug(exam?.name)}.xlsx`;
  downloadBlob(blob, filename);
  return filename;
}

export async function exportRosterTemplateDocx(exam) {
  if (!window.docx) {
    throw new Error('Thư viện xuất Word (.docx) chưa sẵn sàng. Vui lòng tải lại trang.');
  }
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ShadingType } = window.docx;
  const rows = buildRosterTemplateRows(exam);

  const tableRows = rows.map((row, rIdx) => {
    const isHeader = rIdx === 0;
    const shading = isHeader ? { fill: 'E2E8F0', type: ShadingType.CLEAR, color: 'auto' } : undefined;
    return new TableRow({
      tableHeader: isHeader,
      children: row.map((cellText, cIdx) => new TableCell({
        shading,
        children: [
          new Paragraph({
            alignment: cIdx === 1 && !isHeader ? AlignmentType.LEFT : AlignmentType.CENTER,
            children: [
              new TextRun({ text: String(cellText ?? ''), bold: isHeader, size: 22, font: 'Times New Roman' })
            ]
          })
        ]
      }))
    });
  });

  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 120 },
          children: [new TextRun({ text: `MẪU DANH SÁCH THÍ SINH — ${exam?.name || 'KỲ THI MỚI'}`, bold: true, size: 28, font: 'Times New Roman' })]
        }),
        new Paragraph({
          spacing: { after: 80 },
          children: [new TextRun({ text: 'Hướng dẫn: Giữ 3 cột SBD, Họ và tên, Lớp (hoặc giữ nguyên bảng từ phần mềm quản lý có cột SBD và Họ tên). Lưu dạng .docx rồi tải lên app.', italics: true, size: 20, font: 'Times New Roman' })]
        }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows })
      ]
    }]
  });

  const blob = await Packer.toBlob(doc);
  const filename = `mau-danh-sach-hs-${safeFileSlug(exam?.name)}.docx`;
  downloadBlob(blob, filename);
  return filename;
}

export function exportRosterTemplateCsv(exam) {
  const rows = buildRosterTemplateRows(exam);
  const csv = '\uFEFF' + rows.map((row) =>
    row.map((v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',')
  ).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const filename = `mau-danh-sach-hs-${safeFileSlug(exam?.name)}.csv`;
  downloadBlob(blob, filename);
  return filename;
}

/** Xuất bảng điểm thẳng ra file Excel (.xlsx), tách riêng từng lớp thành từng trang tính. */
export async function exportScoresXlsx(exam, exportRows, classLabel = '') {
  if (!window.JSZip) {
    throw new Error('Bộ tạo file Excel (.xlsx) chưa sẵn sàng. Hãy kết nối mạng rồi thử lại hoặc dùng nút Xuất CSV.');
  }
  const header = ['STT', 'SBD', 'Họ và tên', 'Lớp', 'Mã đề', 'Phần I', 'Phần II', 'Phần III', 'Tự luận', 'Tổng điểm', 'Trạng thái', 'Cảnh báo'];
  const byClass = new Map();
  for (const r of exportRows) {
    const rawCls = String(r.className || '').trim();
    const key = rawCls || 'BangDiem';
    if (!byClass.has(key)) byClass.set(key, []);
    byClass.get(key).push(r);
  }
  const sortedKeys = [...byClass.keys()].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true }));
  const usedSheetNames = new Set();
  const sheets = sortedKeys.map((key) => {
    let base = key.replace(/[\\/?*[\]:]/g, '-').slice(0, 28) || 'BangDiem';
    let name = base;
    let n = 2;
    while (usedSheetNames.has(name.toLowerCase())) {
      name = `${base.slice(0, 25)}_${n++}`;
    }
    usedSheetNames.add(name.toLowerCase());
    const rows = [header, ...byClass.get(key).map((r, idx) => [
      idx + 1,
      String(r.sbd || ''),
      String(r.studentName || ''),
      String(r.className || ''),
      String(r.examCode || ''),
      Number(r.part1?.score) || 0,
      Number(r.part2?.score) || 0,
      Number(r.part3?.score) || 0,
      r.essayScore != null && Number.isFinite(Number(r.essayScore)) ? Number(r.essayScore) : '',
      Number(r.totalScore) || 0,
      r.needsReview ? 'Cần kiểm tra' : 'Hợp lệ',
      (r.smartWarnings || []).join(' | ')
    ])];
    return { name, rows };
  });

  const strings = [];
  const index = new Map();
  const str = (value) => {
    const k = String(value ?? '');
    if (!index.has(k)) { index.set(k, strings.length); strings.push(k); }
    return index.get(k);
  };
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const ooxml = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

  const zip = new window.JSZip();
  const colWidths = [6, 12, 28, 10, 10, 9, 9, 9, 9, 11, 14, 34];
  const colsXml = `<cols>${colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;

  sheets.forEach(({ rows }, i) => {
    const data = rows.map((row, r) => `<row r="${r + 1}">${row.map((val, c) => {
      const ref = `${colLetter(c)}${r + 1}`;
      if (r === 0) return `<c r="${ref}" t="s" s="1"><v>${str(val)}</v></c>`;
      if (typeof val === 'number' && Number.isFinite(val)) {
        const styleIdx = c === 9 ? 5 : 4;
        return `<c r="${ref}" s="${styleIdx}"><v>${val}</v></c>`;
      }
      const styleIdx = (c === 2 || c === 11) ? 2 : 3;
      return `<c r="${ref}" t="s" s="${styleIdx}"><v>${str(val)}</v></c>`;
    }).join('')}</row>`).join('');
    zip.file(`xl/worksheets/sheet${i + 1}.xml`, `${head}<worksheet xmlns="${main}"><dimension ref="A1:L${rows.length}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="16"/>${colsXml}<sheetData>${data}</sheetData></worksheet>`);
  });

  zip.file('xl/sharedStrings.xml', `${head}<sst xmlns="${main}" uniqueCount="${strings.length}">${strings.map((v) => `<si><t>${xmlEscape(v)}</t></si>`).join('')}</sst>`);
  const thin = '<left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/>';
  zip.file('xl/styles.xml', `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Times New Roman"/></font><font><b/><sz val="11"/><name val="Times New Roman"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${thin}</border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  zip.file('xl/workbook.xml', `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`);
  const link = (id, type, target) => `<Relationship Id="rId${id}" Type="${rel}/${type}" Target="${target}"/>`;
  zip.file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="${pkg}/relationships">${sheets.map((_, i) => link(i + 1, 'worksheet', `worksheets/sheet${i + 1}.xml`)).join('')}${link(sheets.length + 1, 'styles', 'styles.xml')}${link(sheets.length + 2, 'sharedStrings', 'sharedStrings.xml')}</Relationships>`);
  zip.file('_rels/.rels', `${head}<Relationships xmlns="${pkg}/relationships">${link(1, 'officeDocument', 'xl/workbook.xml')}</Relationships>`);
  const part = (name, type) => `<Override PartName="/xl/${name}" ContentType="${ooxml}.${type}+xml"/>`;
  zip.file('[Content_Types].xml', `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('workbook.xml', 'sheet.main')}${sheets.map((_, i) => part(`worksheets/sheet${i + 1}.xml`, 'worksheet')).join('')}${part('styles.xml', 'styles')}${part('sharedStrings.xml', 'sharedStrings')}</Types>`);

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    mimeType: `${ooxml}.sheet`
  });
  const clsPart = classLabel ? `-${safeFileSlug(classLabel)}` : '';
  const filename = `bang-diem-${safeFileSlug(exam?.name)}${clsPart}.xlsx`;
  downloadBlob(blob, filename);
  return filename;
}
