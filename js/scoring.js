/**
 * js/scoring.js
 * Lõi chấm điểm phiếu trả lời cho nhiều mã đề và chế độ một mã đề duy nhất:
 * - Hỗ trợ giới hạn số câu chấm thực tế theo từng phần (Phần I, II, III)
 * - Thang điểm lũy tiến Phần II (mặc định: 1 ý = 0.1đ, 2 ý = 0.25đ, 3 ý = 0.5đ, 4 ý = 1.0đ; cho phép tùy chỉnh)
 * - So khớp giá trị số thực Phần III (xử lý chuẩn dấu '-' và dấu ',' thập phân)
 */

export const DEFAULT_PROGRESSIVE_PART2 = {
  0: 0,
  1: 0.1,
  2: 0.25,
  3: 0.5,
  4: 1.0
};

export function createDefaultScoringConfig(template) {
  const limits = template?.defaultLimits || { part1: 40, part2: 0, part3: 0 };
  const isMultiPart = (limits.part2 || 0) > 0 || (limits.part3 || 0) > 0;

  return {
    part1: {
      activeCount: limits.part1,
      pointsPerQuestion: isMultiPart ? 0.25 : Number((10 / Math.max(1, limits.part1)).toFixed(4))
    },
    part2: {
      activeCount: limits.part2,
      progressivePoints: { ...DEFAULT_PROGRESSIVE_PART2 }
    },
    part3: {
      activeCount: limits.part3,
      pointsPerQuestion: 0.5,
      tolerance: 1e-6
    }
  };
}

export function normalizeTrueFalseValue(raw) {
  if (raw === true) return 'Đ';
  if (raw === false) return 'S';
  if (raw == null) return '';

  const str = String(raw).trim().toUpperCase();
  if (!str) return '';
  if (['Đ', 'D', 'T', 'TRUE', '1', 'ĐÚNG', 'DUNG'].includes(str)) return 'Đ';
  if (['S', 'F', 'FALSE', '0', 'SAI'].includes(str)) return 'S';
  return '';
}

export function normalizeNumericAnswer(raw) {
  if (raw == null) {
    return { valid: false, raw: '', normalizedStr: '', numericValue: null };
  }

  const rawStr = String(raw).trim();
  if (!rawStr) {
    return { valid: false, raw: '', normalizedStr: '', numericValue: null };
  }

  let cleaned = rawStr
    .replace(/\s+/g, '')
    .replace(/[−–—]/g, '-')
    .replace(/,/g, '.');

  if (cleaned.startsWith('.')) cleaned = `0${cleaned}`;
  if (cleaned.startsWith('-.')) cleaned = `-0${cleaned.slice(1)}`;

  const isStrictReal = /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned);
  if (!isStrictReal) {
    return { valid: false, raw: rawStr, normalizedStr: cleaned, numericValue: null };
  }

  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { valid: false, raw: rawStr, normalizedStr: cleaned, numericValue: null };
  }

  const safeNum = Object.is(num, -0) ? 0 : num;
  return {
    valid: true,
    raw: rawStr,
    normalizedStr: String(safeNum),
    numericValue: safeNum
  };
}

export function compareShortAnswer(studentRaw, keyRaw, tolerance = 1e-6) {
  const studentParsed = normalizeNumericAnswer(studentRaw);
  const keyStr = keyRaw == null ? '' : String(keyRaw).trim();

  if (!keyStr) {
    return { isCorrect: false, studentParsed, keyParsed: normalizeNumericAnswer('') };
  }

  const candidateKeys = keyStr.split(/[;|]/).map((s) => s.trim()).filter(Boolean);
  let firstKeyParsed = null;

  for (const candidate of candidateKeys) {
    const keyParsed = normalizeNumericAnswer(candidate);
    if (!firstKeyParsed) firstKeyParsed = keyParsed;

    if (studentParsed.valid && keyParsed.valid) {
      if (Math.abs(studentParsed.numericValue - keyParsed.numericValue) <= tolerance) {
        return { isCorrect: true, studentParsed, keyParsed };
      }
    } else if (
      studentParsed.normalizedStr &&
      keyParsed.normalizedStr &&
      studentParsed.normalizedStr.toUpperCase() === keyParsed.normalizedStr.toUpperCase()
    ) {
      return { isCorrect: true, studentParsed, keyParsed };
    }
  }

  return {
    isCorrect: false,
    studentParsed,
    keyParsed: firstKeyParsed || normalizeNumericAnswer(keyStr)
  };
}

export function roundScore(val, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round((Number(val) + Number.EPSILON) * factor) / factor;
}

export function calculateMaxScore(scoringConfig, template) {
  const maxP1Limit = template?.sections?.part1?.totalQuestions || 0;
  const maxP2Limit = template?.sections?.part2?.totalQuestions || 0;
  const maxP3Limit = template?.sections?.part3?.totalQuestions || 0;

  const p1Count = Math.min(Math.max(0, Number(scoringConfig?.part1?.activeCount || 0)), maxP1Limit);
  const p2Count = Math.min(Math.max(0, Number(scoringConfig?.part2?.activeCount || 0)), maxP2Limit);
  const p3Count = Math.min(Math.max(0, Number(scoringConfig?.part3?.activeCount || 0)), maxP3Limit);

  const p1Pts = Number(scoringConfig?.part1?.pointsPerQuestion || 0);
  const p2Full = Number(scoringConfig?.part2?.progressivePoints?.[4] ?? DEFAULT_PROGRESSIVE_PART2[4]);
  const p3Pts = Number(scoringConfig?.part3?.pointsPerQuestion || 0);

  const part1 = roundScore(p1Count * p1Pts, 4);
  const part2 = roundScore(p2Count * p2Full, 4);
  const part3 = roundScore(p3Count * p3Pts, 4);

  return {
    part1,
    part2,
    part3,
    total: roundScore(part1 + part2 + part3, 2)
  };
}

/**
 * Lõi chấm điểm một phiếu trả lời.
 * @param {object} studentSheet
 * @param {Record<string, object>} answerKeysByCode
 * @param {object} scoringConfig
 * @param {object} template
 * @param {{ singleExamCodeMode?: boolean, fallbackExamCode?: string }} options
 */
export function gradeExam(studentSheet, answerKeysByCode, scoringConfig, template, options = {}) {
  const sbd = String(studentSheet?.sbd || '').trim();
  const rawExamCode = String(studentSheet?.examCode || '').trim();
  const singleMode = Boolean(options?.singleExamCodeMode);
  const availableCodes = Object.keys(answerKeysByCode || {});

  let resolvedExamCode = rawExamCode;
  let answerKey = answerKeysByCode?.[rawExamCode];

  // Chế độ 1 mã đề: tự động dùng mã đề duy nhất (hoặc mã đề đang chọn) kể cả khi thí sinh bỏ trống hoặc tô sai mã đề
  if (singleMode && availableCodes.length > 0) {
    const chosenCode =
      (options.fallbackExamCode && answerKeysByCode[options.fallbackExamCode] && options.fallbackExamCode) ||
      availableCodes[0];
    resolvedExamCode = chosenCode;
    answerKey = answerKeysByCode[chosenCode];
  }

  const warnings = [];
  if (!answerKey) {
    return {
      status: 'MISSING_EXAM_CODE',
      sbd,
      examCode: rawExamCode,
      resolvedExamCode: '',
      totalScore: 0,
      maxScore: calculateMaxScore(scoringConfig, template).total,
      warnings: [
        `Chưa có đáp án cho mã đề "${rawExamCode || 'trống'}". Vui lòng sửa lại mã đề hoặc bổ sung đáp án trong mục Kỳ thi & Đáp án.`
      ],
      part1: { score: 0, maxScore: 0, correctCount: 0, activeCount: 0, details: [] },
      part2: { score: 0, maxScore: 0, correctCount: 0, activeCount: 0, details: [] },
      part3: { score: 0, maxScore: 0, correctCount: 0, activeCount: 0, details: [] }
    };
  }

  const studentAns = studentSheet?.answers || {};
  const maxScores = calculateMaxScore(scoringConfig, template);

  // PHẦN I
  const maxP1Limit = template?.sections?.part1?.totalQuestions || 0;
  const p1Active = Math.min(Math.max(0, Number(scoringConfig?.part1?.activeCount || 0)), maxP1Limit);
  const p1Point = Number(scoringConfig?.part1?.pointsPerQuestion || 0);
  let p1Score = 0;
  let p1Correct = 0;
  const p1Details = [];

  for (let q = 1; q <= p1Active; q++) {
    const keyVal = String(answerKey?.part1?.[q] || '').trim().toUpperCase();
    const stuVal = String(studentAns?.part1?.[q] || '').trim().toUpperCase();
    const isCorrect = Boolean(keyVal) && stuVal === keyVal;
    if (!keyVal) warnings.push(`Phần I - Câu ${q} chưa được nhập đáp án.`);
    const earned = isCorrect ? p1Point : 0;
    if (isCorrect) p1Correct += 1;
    p1Score += earned;
    p1Details.push({ question: q, student: stuVal, key: keyVal, isCorrect, score: roundScore(earned, 4) });
  }

  // PHẦN II
  const maxP2Limit = template?.sections?.part2?.totalQuestions || 0;
  const p2Active = Math.min(Math.max(0, Number(scoringConfig?.part2?.activeCount || 0)), maxP2Limit);
  const progressive = { ...DEFAULT_PROGRESSIVE_PART2, ...(scoringConfig?.part2?.progressivePoints || {}) };
  let p2Score = 0;
  let p2FullCorrect = 0;
  const p2Details = [];
  const subKeys = ['a', 'b', 'c', 'd'];

  for (let q = 1; q <= p2Active; q++) {
    const keyQ = answerKey?.part2?.[q] || {};
    const stuQ = studentAns?.part2?.[q] || {};
    let matchedSubCount = 0;
    const subDetails = {};

    for (const sub of subKeys) {
      const kVal = normalizeTrueFalseValue(keyQ[sub]);
      const sVal = normalizeTrueFalseValue(stuQ[sub]);
      const subCorrect = Boolean(kVal) && sVal === kVal;
      if (!kVal) warnings.push(`Phần II - Câu ${q}${sub} chưa được nhập đáp án.`);
      if (subCorrect) matchedSubCount += 1;
      subDetails[sub] = { student: sVal, key: kVal, isCorrect: subCorrect };
    }

    const earned = Number(progressive[matchedSubCount] ?? 0);
    if (matchedSubCount === 4) p2FullCorrect += 1;
    p2Score += earned;
    p2Details.push({ question: q, matchedSubCount, subDetails, score: roundScore(earned, 4) });
  }

  // PHẦN III
  const maxP3Limit = template?.sections?.part3?.totalQuestions || 0;
  const p3Active = Math.min(Math.max(0, Number(scoringConfig?.part3?.activeCount || 0)), maxP3Limit);
  const p3Point = Number(scoringConfig?.part3?.pointsPerQuestion || 0);
  const p3Tolerance = Number(scoringConfig?.part3?.tolerance ?? 1e-6);
  let p3Score = 0;
  let p3Correct = 0;
  const p3Details = [];

  for (let q = 1; q <= p3Active; q++) {
    const keyVal = answerKey?.part3?.[q] ?? '';
    const stuVal = studentAns?.part3?.[q] ?? '';
    const compared = compareShortAnswer(stuVal, keyVal, p3Tolerance);
    if (!String(keyVal).trim()) warnings.push(`Phần III - Câu ${q} chưa được nhập đáp án.`);
    const earned = compared.isCorrect ? p3Point : 0;
    if (compared.isCorrect) p3Correct += 1;
    p3Score += earned;
    p3Details.push({
      question: q,
      student: String(stuVal).trim(),
      studentNumeric: compared.studentParsed.numericValue,
      key: String(keyVal).trim(),
      keyNumeric: compared.keyParsed.numericValue,
      isCorrect: compared.isCorrect,
      score: roundScore(earned, 4)
    });
  }

  const finalP1 = roundScore(p1Score, 2);
  const finalP2 = roundScore(p2Score, 2);
  const finalP3 = roundScore(p3Score, 2);
  const totalScore = roundScore(finalP1 + finalP2 + finalP3, 2);

  return {
    status: 'OK',
    sbd,
    examCode: resolvedExamCode,
    resolvedExamCode,
    totalScore,
    maxScore: maxScores.total,
    warnings,
    part1: { score: finalP1, maxScore: maxScores.part1, correctCount: p1Correct, activeCount: p1Active, details: p1Details },
    part2: { score: finalP2, maxScore: maxScores.part2, correctCount: p2FullCorrect, activeCount: p2Active, details: p2Details },
    part3: { score: finalP3, maxScore: maxScores.part3, correctCount: p3Correct, activeCount: p3Active, details: p3Details }
  };
}
