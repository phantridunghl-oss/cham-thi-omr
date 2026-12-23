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

/**
 * Helper chuyển bbox chuẩn hóa [x, y, w, h] thành cấu hình lưới chữ số dọc (SBD / Mã đề)
 */
function createDigitSectionFromBbox({ label, cols, bbox, radius = 0.0082 }) {
  const [bx, by, bw, bh] = bbox;
  const padX = cols > 1 ? bw / (cols * 2) : bw / 2;
  const padY = bh / 20;
  return {
    type: 'vertical_digits',
    label,
    cols,
    rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
    bbox: [...bbox],
    xStart: clamp01(bx + padX),
    xEnd: clamp01(bx + bw - padX),
    yStart: clamp01(by + padY),
    yEnd: clamp01(by + bh - padY),
    radius
  };
}

/**
 * Helper chuyển bbox chuẩn hóa [x, y, w, h] thành lưới trắc nghiệm ABCD nhiều khối (mcq_grid)
 */
function createMcqSectionFromBbox({
  label,
  totalQuestions,
  blockCount,
  questionsPerBlock,
  blockGapRatio = 0.08,
  bbox,
  radius = 0.0085
}) {
  const [bx, by, bw, bh] = bbox;
  const gapW = blockCount > 1 ? bw * blockGapRatio : 0;
  const blockW = (bw - gapW * (blockCount - 1)) / blockCount;
  const padY = bh / Math.max(2, questionsPerBlock * 2);
  const blocks = [];

  for (let b = 0; b < blockCount; b++) {
    const startQ = b * questionsPerBlock + 1;
    const count = Math.min(questionsPerBlock, totalQuestions - b * questionsPerBlock);
    if (count <= 0) break;
    const blockLeft = bx + b * (blockW + gapW);
    // Chừa ~18% bên trái mỗi khối cho số thứ tự câu, 4 đáp án A-B-C-D trải đều phần còn lại
    const optLeft = blockLeft + blockW * 0.18;
    const optRight = blockLeft + blockW * 0.94;
    blocks.push({
      startQuestion: startQ,
      count,
      xStart: clamp01(optLeft),
      xEnd: clamp01(optRight),
      yStart: clamp01(by + padY),
      yEnd: clamp01(by + bh - padY)
    });
  }

  return {
    type: 'mcq_grid',
    label,
    totalQuestions,
    options: ['A', 'B', 'C', 'D'],
    blockCount,
    questionsPerBlock,
    blockGapRatio,
    bbox: [...bbox],
    radius,
    blocks
  };
}

/**
 * Helper chuyển bbox chuẩn hóa [x, y, w, h] thành cụm Đúng/Sai a-d (true_false_cluster)
 */
function createTrueFalseSectionFromBbox({
  label,
  totalQuestions,
  bbox,
  blockGapRatio = 0.04,
  radius = 0.0082
}) {
  const [bx, by, bw, bh] = bbox;
  const gapW = totalQuestions > 1 ? bw * blockGapRatio : 0;
  const blockW = (bw - gapW * (totalQuestions - 1)) / totalQuestions;
  const padY = bh / 8;
  const blocks = [];

  for (let i = 0; i < totalQuestions; i++) {
    const left = bx + i * (blockW + gapW);
    blocks.push({
      question: i + 1,
      xTrue: clamp01(left + blockW * 0.34),
      xFalse: clamp01(left + blockW * 0.78),
      yStart: clamp01(by + padY),
      yEnd: clamp01(by + bh - padY)
    });
  }

  return {
    type: 'true_false_cluster',
    label,
    totalQuestions,
    subItems: ['a', 'b', 'c', 'd'],
    options: ['Đ', 'S'],
    bbox: [...bbox],
    radius,
    blocks
  };
}

/**
 * Helper chuyển bbox chuẩn hóa [x, y, w, h] thành lưới Trả lời ngắn 4 cột (short_answer_grid)
 */
function createShortAnswerSectionFromBbox({
  label,
  totalQuestions,
  colsPerQuestion = 4,
  bbox,
  blockGapRatio = 0.045,
  radius = 0.0076
}) {
  const [bx, by, bw, bh] = bbox;
  const gapW = totalQuestions > 1 ? bw * blockGapRatio : 0;
  const blockW = (bw - gapW * (totalQuestions - 1)) / totalQuestions;
  const padY = bh / 24;
  const blocks = [];

  for (let i = 0; i < totalQuestions; i++) {
    const left = bx + i * (blockW + gapW);
    blocks.push({
      question: i + 1,
      xStart: clamp01(left + blockW * 0.14),
      xEnd: clamp01(left + blockW * 0.92),
      yStart: clamp01(by + padY),
      yEnd: clamp01(by + bh - padY)
    });
  }

  return {
    type: 'short_answer_grid',
    label,
    totalQuestions,
    colsPerQuestion,
    rows: ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
    rowAllowedCols: {
      '-': [0],
      ',': [1, 2]
    },
    bbox: [...bbox],
    radius,
    blocks
  };
}

export const BUILTIN_TEMPLATES = {
  thpt_2025_3_phan: {
    id: 'thpt_2025_3_phan',
    name: 'Mẫu phiếu THPT 2025 (3 phần)',
    shortName: 'THPT 2025 (3P)',
    description: 'SBD 6 cột, Mã đề 3 cột • P.I: 40 câu ABCD • P.II: 8 câu Đúng/Sai (a-d) • P.III: 6 câu trả lời ngắn (4 cột)',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 40, part2: 8, part3: 6 },
    sections: {
      sbd: {
        type: 'grid_digits',
        label: 'Số báo danh',
        cols: 6,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.725,
        xEnd: 0.840,
        yStart: 0.082,
        yEnd: 0.278,
        radius: 0.0082
      },
      examCode: {
        type: 'grid_digits',
        label: 'Mã đề thi',
        cols: 3,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.880,
        xEnd: 0.930,
        yStart: 0.082,
        yEnd: 0.278,
        radius: 0.0082
      },
      part1: {
        type: 'mcq',
        label: 'Phần I - Trắc nghiệm nhiều lựa chọn',
        totalQuestions: 40,
        options: ['A', 'B', 'C', 'D'],
        radius: 0.0082,
        blocks: [
          { startQuestion: 1,  count: 10, xStart: 0.132, xEnd: 0.262, yStart: 0.362, yEnd: 0.506 },
          { startQuestion: 11, count: 10, xStart: 0.348, xEnd: 0.478, yStart: 0.362, yEnd: 0.506 },
          { startQuestion: 21, count: 10, xStart: 0.562, xEnd: 0.692, yStart: 0.362, yEnd: 0.506 },
          { startQuestion: 31, count: 10, xStart: 0.778, xEnd: 0.908, yStart: 0.362, yEnd: 0.506 }
        ]
      },
      part2: {
        type: 'true_false',
        label: 'Phần II - Trắc nghiệm Đúng/Sai',
        totalQuestions: 8,
        subItems: ['a', 'b', 'c', 'd'],
        options: ['Đ', 'S'],
        radius: 0.0082,
        blocks: [
          { question: 1, xTrue: 0.132, xFalse: 0.174, yStart: 0.592, yEnd: 0.640 },
          { question: 2, xTrue: 0.218, xFalse: 0.260, yStart: 0.592, yEnd: 0.640 },
          { question: 3, xTrue: 0.348, xFalse: 0.390, yStart: 0.592, yEnd: 0.640 },
          { question: 4, xTrue: 0.434, xFalse: 0.476, yStart: 0.592, yEnd: 0.640 },
          { question: 5, xTrue: 0.562, xFalse: 0.604, yStart: 0.592, yEnd: 0.640 },
          { question: 6, xTrue: 0.648, xFalse: 0.690, yStart: 0.592, yEnd: 0.640 },
          { question: 7, xTrue: 0.778, xFalse: 0.820, yStart: 0.592, yEnd: 0.640 },
          { question: 8, xTrue: 0.864, xFalse: 0.906, yStart: 0.592, yEnd: 0.640 }
        ]
      },
      part3: {
        type: 'short_answer',
        label: 'Phần III - Trả lời ngắn',
        totalQuestions: 6,
        colsPerQuestion: 4,
        rows: ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        rowAllowedCols: {
          '-': [0],
          ',': [1, 2]
        },
        radius: 0.0076,
        blocks: [
          { question: 1, xStart: 0.118, xEnd: 0.212, yStart: 0.735, yEnd: 0.922 },
          { question: 2, xStart: 0.258, xEnd: 0.352, yStart: 0.735, yEnd: 0.922 },
          { question: 3, xStart: 0.398, xEnd: 0.492, yStart: 0.735, yEnd: 0.922 },
          { question: 4, xStart: 0.538, xEnd: 0.632, yStart: 0.735, yEnd: 0.922 },
          { question: 5, xStart: 0.678, xEnd: 0.772, yStart: 0.735, yEnd: 0.922 },
          { question: 6, xStart: 0.818, xEnd: 0.912, yStart: 0.735, yEnd: 0.922 }
        ]
      }
    }
  },

  thcs_2025_mixed: {
    id: 'thcs_2025_mixed',
    name: 'Mẫu phiếu kiểm tra định kỳ 2025 (THCS / Giữa kỳ)',
    shortName: 'THCS 2025 (3P)',
    description: 'SBD 6 cột, Mã đề 3 cột • P.I: 28 câu ABCD (2 cột x 14) • P.II: 4 câu Đúng/Sai (a-d) • P.III: 4 câu trả lời ngắn (4 cột)',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 28, part2: 4, part3: 4 },
    sections: {
      sbd: createDigitSectionFromBbox({
        label: 'Số báo danh',
        cols: 6,
        bbox: [0.680, 0.140, 0.120, 0.200],
        radius: 0.008
      }),
      examCode: createDigitSectionFromBbox({
        label: 'Mã đề thi',
        cols: 3,
        bbox: [0.820, 0.140, 0.060, 0.200],
        radius: 0.008
      }),
      part1: createMcqSectionFromBbox({
        label: 'Phần I - 28 câu trắc nghiệm ABCD',
        totalQuestions: 28,
        blockCount: 2,
        questionsPerBlock: 14,
        blockGapRatio: 0.080,
        bbox: [0.115, 0.380, 0.770, 0.250],
        radius: 0.0078
      }),
      part2: createTrueFalseSectionFromBbox({
        label: 'Phần II - 4 câu Đúng/Sai (a-d)',
        totalQuestions: 4,
        bbox: [0.115, 0.660, 0.770, 0.095],
        blockGapRatio: 0.050,
        radius: 0.008
      }),
      part3: createShortAnswerSectionFromBbox({
        label: 'Phần III - 4 câu trả lời ngắn',
        totalQuestions: 4,
        colsPerQuestion: 4,
        bbox: [0.115, 0.785, 0.770, 0.180],
        blockGapRatio: 0.055,
        radius: 0.0074
      })
    }
  },

  mcq_40_standard: {
    id: 'mcq_40_standard',
    name: 'Mẫu phiếu 40 câu ABCD truyền thống',
    shortName: '40 câu ABCD',
    description: 'SBD 6 cột, Mã đề 3 cột • 40 câu trắc nghiệm ABCD chia 2 cột lớn (1–20, 21–40)',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 40, part2: 0, part3: 0 },
    sections: {
      sbd: createDigitSectionFromBbox({
        label: 'Số báo danh',
        cols: 6,
        bbox: [0.650, 0.120, 0.130, 0.220],
        radius: 0.0085
      }),
      examCode: createDigitSectionFromBbox({
        label: 'Mã đề thi',
        cols: 3,
        bbox: [0.810, 0.120, 0.065, 0.220],
        radius: 0.0085
      }),
      part1: createMcqSectionFromBbox({
        label: 'Phần I - 40 câu trắc nghiệm ABCD',
        totalQuestions: 40,
        blockCount: 2,
        questionsPerBlock: 20,
        blockGapRatio: 0.080,
        bbox: [0.110, 0.380, 0.780, 0.540],
        radius: 0.0095
      })
    }
  },

  mcq_50_standard: {
    id: 'mcq_50_standard',
    name: 'Mẫu phiếu 50 câu ABCD tiêu chuẩn',
    shortName: '50 câu ABCD',
    description: 'SBD 6 cột, Mã đề 3 cột • 50 câu trắc nghiệm ABCD chia 2 cột lớn (1–25, 26–50)',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 50, part2: 0, part3: 0 },
    sections: {
      sbd: {
        type: 'grid_digits',
        label: 'Số báo danh',
        cols: 6,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.580,
        xEnd: 0.740,
        yStart: 0.080,
        yEnd: 0.275,
        radius: 0.009
      },
      examCode: {
        type: 'grid_digits',
        label: 'Mã đề thi',
        cols: 3,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.810,
        xEnd: 0.890,
        yStart: 0.080,
        yEnd: 0.275,
        radius: 0.009
      },
      part1: {
        type: 'mcq',
        label: 'Phần I - 50 câu trắc nghiệm ABCD',
        totalQuestions: 50,
        options: ['A', 'B', 'C', 'D'],
        radius: 0.0095,
        blocks: [
          { startQuestion: 1,  count: 25, xStart: 0.160, xEnd: 0.400, yStart: 0.340, yEnd: 0.920 },
          { startQuestion: 26, count: 25, xStart: 0.620, xEnd: 0.860, yStart: 0.340, yEnd: 0.920 }
        ]
      }
    }
  },

  mcq_60_english: {
    id: 'mcq_60_english',
    name: 'Mẫu phiếu 60 câu ABCD (Tiếng Anh / Ngoại ngữ)',
    shortName: '60 câu Tiếng Anh',
    description: 'SBD 6 cột, Mã đề 3 cột • 60 câu trắc nghiệm ABCD chia 3 cột lớn (1–20, 21–40, 41–60)',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 60, part2: 0, part3: 0 },
    sections: {
      sbd: createDigitSectionFromBbox({
        label: 'Số báo danh',
        cols: 6,
        bbox: [0.650, 0.110, 0.130, 0.210],
        radius: 0.0085
      }),
      examCode: createDigitSectionFromBbox({
        label: 'Mã đề thi',
        cols: 3,
        bbox: [0.810, 0.110, 0.065, 0.210],
        radius: 0.0085
      }),
      part1: createMcqSectionFromBbox({
        label: 'Phần I - 60 câu trắc nghiệm ABCD',
        totalQuestions: 60,
        blockCount: 3,
        questionsPerBlock: 20,
        blockGapRatio: 0.050,
        bbox: [0.100, 0.360, 0.800, 0.570],
        radius: 0.0088
      })
    }
  },

  quiz_20_compact: {
    id: 'quiz_20_compact',
    name: 'Mẫu phiếu 20 câu nhanh (Khổ A5 / 15 phút)',
    shortName: '20 câu nhanh',
    description: 'SBD 6 cột, Mã đề 3 cột • 20 câu trắc nghiệm ABCD gọn nhẹ chia 2 khối (1–10, 11–20)',
    paperSize: 'A5',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 20, part2: 0, part3: 0 },
    sections: {
      sbd: {
        type: 'grid_digits',
        label: 'Số báo danh',
        cols: 6,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.120,
        xEnd: 0.420,
        yStart: 0.120,
        yEnd: 0.430,
        radius: 0.012
      },
      examCode: {
        type: 'grid_digits',
        label: 'Mã đề thi',
        cols: 3,
        rows: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
        xStart: 0.650,
        xEnd: 0.810,
        yStart: 0.120,
        yEnd: 0.430,
        radius: 0.012
      },
      part1: {
        type: 'mcq',
        label: 'Phần I - 20 câu trắc nghiệm ABCD',
        totalQuestions: 20,
        options: ['A', 'B', 'C', 'D'],
        radius: 0.013,
        blocks: [
          { startQuestion: 1,  count: 10, xStart: 0.140, xEnd: 0.410, yStart: 0.520, yEnd: 0.900 },
          { startQuestion: 11, count: 10, xStart: 0.600, xEnd: 0.870, yStart: 0.520, yEnd: 0.900 }
        ]
      }
    }
  },

  quiz_10_mini: {
    id: 'quiz_10_mini',
    name: 'Mẫu phiếu kiểm tra nhanh 10 câu (15 phút)',
    shortName: '10 câu nhanh',
    description: 'SBD 4 cột, Mã đề 2 cột • 10 câu trắc nghiệm ABCD (1 cột lớn duy nhất)',
    paperSize: 'A5',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 10, part2: 0, part3: 0 },
    sections: {
      sbd: createDigitSectionFromBbox({
        label: 'Số báo danh',
        cols: 4,
        bbox: [0.660, 0.150, 0.110, 0.280],
        radius: 0.0105
      }),
      examCode: createDigitSectionFromBbox({
        label: 'Mã đề thi',
        cols: 2,
        bbox: [0.800, 0.150, 0.055, 0.280],
        radius: 0.0105
      }),
      part1: createMcqSectionFromBbox({
        label: 'Phần I - 10 câu trắc nghiệm ABCD',
        totalQuestions: 10,
        blockCount: 1,
        questionsPerBlock: 10,
        blockGapRatio: 0,
        bbox: [0.150, 0.480, 0.700, 0.440],
        radius: 0.014
      })
    }
  }
};

// Giữ tương thích ngược với export TEMPLATES
// Bộ phiếu ABCD bổ sung: [số câu, số cột, chiều cao vùng trả lời, bán kính ô]
for (const [total, cols, height, radius] of [
  [15, 3, 0.16, 0.0095],
  [25, 5, 0.16, 0.0088],
  [30, 3, 0.30, 0.0092],
  [45, 3, 0.45, 0.0090],
  [80, 4, 0.57, 0.0085],
  [100, 4, 0.58, 0.0082],
  [120, 4, 0.59, 0.0078]
]) {
  const id = `mcq_${total}_abcd`;
  BUILTIN_TEMPLATES[id] = {
    id,
    name: `Mẫu phiếu ${total} câu ABCD`,
    shortName: `${total} câu ABCD`,
    description: `SBD 6 cột, Mã đề 3 cột • ${total} câu trắc nghiệm ABCD chia ${cols} cột`,
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: total, part2: 0, part3: 0 },
    sections: {
      sbd: createDigitSectionFromBbox({ label: 'Số báo danh', cols: 6, bbox: [0.650, 0.110, 0.130, 0.210], radius: 0.0085 }),
      examCode: createDigitSectionFromBbox({ label: 'Mã đề thi', cols: 3, bbox: [0.810, 0.110, 0.065, 0.210], radius: 0.0085 }),
      part1: createMcqSectionFromBbox({
        label: `Phần I - ${total} câu trắc nghiệm ABCD`,
        totalQuestions: total,
        blockCount: cols,
        questionsPerBlock: total / cols,
        blockGapRatio: 0.03,
        bbox: [0.060, 0.360, 0.880, height],
        radius
      })
    }
  };
}

// Phiếu 3 phần mẫu Bộ GD&ĐT (toạ độ đo từ phiếu thật, chuẩn hoá theo 4 ô đen ngoài cùng)
{
  const G = {"sbd":[[0.7632,0.0791],[0.8729,0.0787],[0.87,0.2695],[0.7623,0.2697]],"code":[[0.9262,0.0757],[0.971,0.0756],[0.966,0.2684],[0.923,0.2683]],"p1":[[[0.0964,0.3739],[0.2335,0.374],[0.2322,0.521],[0.0955,0.5207]],[[0.3259,0.3735],[0.466,0.3736],[0.4647,0.5208],[0.3259,0.5211]],[[0.557,0.3731],[0.6967,0.372],[0.6964,0.5201],[0.5563,0.521]],[[0.7897,0.3715],[0.9274,0.37],[0.928,0.5177],[0.7899,0.5197]]],"p2":[[[0.093,0.609],[0.1385,0.6097],[0.1389,0.6578],[0.0927,0.6572]],[[0.1864,0.6098],[0.2311,0.6093],[0.2314,0.6575],[0.1852,0.6574]],[[0.3246,0.6095],[0.3719,0.6096],[0.3713,0.6579],[0.3249,0.6578]],[[0.4175,0.6098],[0.4648,0.6093],[0.4649,0.6576],[0.4177,0.6575]],[[0.5562,0.609],[0.6036,0.6085],[0.6027,0.6569],[0.5562,0.6568]],[[0.6502,0.6081],[0.6977,0.6076],[0.6976,0.656],[0.6501,0.6559]],[[0.7902,0.6061],[0.8361,0.6057],[0.8367,0.6542],[0.79,0.6546]],[[0.8821,0.6047],[0.9289,0.6042],[0.9294,0.6527],[0.8818,0.6532]]],"p3":[[[0.0831,0.7539],[0.1786,0.7536],[0.1761,0.9414],[0.081,0.9415]],[[0.2321,0.7526],[0.3279,0.7523],[0.3273,0.9403],[0.2319,0.9404]],[[0.3808,0.7513],[0.4767,0.751],[0.4771,0.9392],[0.3815,0.9394]],[[0.5281,0.75],[0.6242,0.7498],[0.6257,0.9382],[0.5299,0.9383]],[[0.6782,0.7488],[0.7746,0.7485],[0.7763,0.9371],[0.6802,0.9372]],[[0.827,0.7475],[0.9236,0.7472],[0.9255,0.936],[0.8293,0.9362]]]};
  // Lưới ô tròn nội suy từ 4 ô ở góc: [trên-trái, trên-phải, dưới-phải, dưới-trái]
  const at = ([a, b, c, d], u, v) => [0, 1].map((i) => Number(((a[i] * (1 - u) + b[i] * u) * (1 - v) + (d[i] * (1 - u) + c[i] * u) * v).toFixed(4)));
  const bubbles = [];
  const add = (section, question, subItem, value, grid, u, v) => {
    const [x, y] = at(grid, u, v);
    bubbles.push({ section, question, subItem, value, x, y, r: 0.0092 });
  };
  for (const [sec, grid, cols] of [['sbd', G.sbd, 6], ['examCode', G.code, 3]]) {
    for (let c = 0; c < cols; c++) for (let d = 0; d < 10; d++) add(sec, null, c, String(d), grid, c / (cols - 1), d / 9);
  }
  G.p1.forEach((grid, block) => {
    for (let row = 0; row < 10; row++) ['A', 'B', 'C', 'D'].forEach((val, o) => add('part1', block * 10 + row + 1, null, val, grid, o / 3, row / 9));
  });
  G.p2.forEach((grid, q) => {
    ['a', 'b', 'c', 'd'].forEach((sub, row) => ['Đ', 'S'].forEach((val, o) => add('part2', q + 1, sub, val, grid, o, row / 3)));
  });
  G.p3.forEach((grid, q) => {
    ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].forEach((val, row) => {
      const cols = val === '-' ? [0] : val === ',' ? [1, 2] : [0, 1, 2, 3];
      cols.forEach((c) => add('part3', q + 1, c, val, grid, c / 3, row / 11));
    });
  });
  BUILTIN_TEMPLATES.bgd_3_phan = {
    id: 'bgd_3_phan',
    name: 'Mẫu phiếu Bộ GD&ĐT 3 phần (40 - 8 - 6)',
    shortName: 'Phiếu Bộ GD 3 phần',
    description: 'Mẫu phiếu in chuẩn Bộ GD&ĐT: SBD 6 cột, Mã đề 3 cột • P.I: 40 câu ABCD • P.II: 8 câu Đúng/Sai • P.III: 6 câu trả lời ngắn',
    paperSize: 'A4',
    aspectRatio: 0.707,
    referenceFrame: 'fiducial_4_corners',
    fiducials: STANDARD_FIDUCIALS,
    defaultLimits: { part1: 40, part2: 8, part3: 6 },
    sections: {
      sbd: { label: 'Số báo danh', cols: 6 },
      examCode: { label: 'Mã đề thi', cols: 3 },
      part1: { label: 'Phần I', totalQuestions: 40 },
      part2: { label: 'Phần II', totalQuestions: 8 },
      part3: { label: 'Phần III', totalQuestions: 6, colsPerQuestion: 4 }
    },
    customBubbles: bubbles
  };
}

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

export function getTemplateCalibration(templateId) {
  const all = getAllCalibrations();
  return all[templateId] || {};
}

export function saveTemplateCalibration(templateId, sectionCalibrations) {
  const all = getAllCalibrations();
  all[templateId] = sectionCalibrations;
  safeWriteStorage(CALIBRATIONS_KEY, all);
}

export function resetTemplateCalibration(templateId) {
  const all = getAllCalibrations();
  delete all[templateId];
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
