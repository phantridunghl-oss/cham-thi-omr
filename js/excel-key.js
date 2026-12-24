/**
 * Đọc file đáp án .xlsx / .csv / .docx.
 * Bố cục: cột đầu là số câu, mỗi cột sau là một mã đề (dòng tiêu đề ghi mã đề).
 * Phần I: A-D • Phần II: "ĐSĐS" hoặc từng dòng 1a, 1b... • Phần III: số.
 */
const colIndex = (ref) => [...ref.match(/^[A-Z]+/)[0]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(file) {
  if (!window.JSZip) throw new Error('Bộ đọc Excel chưa tải xong. Hãy kết nối mạng rồi mở lại app.');
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const xml = async (path) => {
    const entry = zip.file(path);
    return entry ? new DOMParser().parseFromString(await entry.async('string'), 'application/xml') : null;
  };
  const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
  const shared = await xml('xl/sharedStrings.xml');
  const strings = shared ? tags(shared, 'si').map((si) => tags(si, 't').map((t) => t.textContent).join('')) : [];
  const first = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
  if (!first) throw new Error('File Excel không có trang tính nào.');
  return tags(await xml(first), 'row').map((row) => {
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
}

async function readCsv(file) {
  const text = (await file.text()).replace(/^\uFEFF/, '');
  const head = text.split('\n')[0];
  const sep = head.includes('\t') ? '\t' : head.includes(';') ? ';' : ',';
  return text.split(/\r?\n/).map((line) => line.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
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
