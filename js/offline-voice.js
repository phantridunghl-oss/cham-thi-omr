// ============================================================================
// OFFLINE-VOICE.JS — Giọng đọc Tiếng Việt đóng gói sẵn (đồng bộ iOS / Android / PC)
// Phát bằng Web Audio API từ audio sprite MP3 precached — 100% ngoại tuyến.
// ============================================================================

export const BUNDLED_VOICES = [
  { id: 'bundled:nu', voice: 'nu', label: 'Nữ chuẩn — Đồng bộ ĐT/iOS/PC (Khuyên dùng)', rateMul: 1.0 },
  { id: 'bundled:nam', voice: 'nam', label: 'Nam rõ — Đồng bộ ĐT/iOS/PC', rateMul: 1.0 },
  { id: 'bundled:nu_cham', voice: 'nu', label: 'Nữ đọc chậm, rõ từng câu (Đồng bộ)', rateMul: 0.86 },
  { id: 'bundled:nam_cham', voice: 'nam', label: 'Nam đọc chậm, rõ từng câu (Đồng bộ)', rateMul: 0.86 }
];

const SPRITE_MANIFEST_URL = 'audio/sprites.json';

let audioCtx = null;
let spriteManifestPromise = null;
const decodedVoiceCache = new Map(); // voiceKey -> Promise<{ buffer, tokens, drift }>
const activeSources = new Set();
let activeTimers = [];
let playSeqId = 0;

function getAudioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

/** Mở khóa AudioContext trên iOS Safari ngay khi người dùng chạm lần đầu. */
export function unlockBundledAudio() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const silent = ctx.createBuffer(1, 1, ctx.sampleRate || 24000);
    const src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    src.start(0);
  } catch {}
}

let unlockBound = false;
export function bindBundledAudioUnlock() {
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;
  const handler = () => {
    unlockBundledAudio();
    if (audioCtx && audioCtx.state === 'running') {
      window.removeEventListener('pointerdown', handler, true);
      window.removeEventListener('touchstart', handler, true);
      window.removeEventListener('click', handler, true);
    }
  };
  window.addEventListener('pointerdown', handler, { capture: true, passive: true });
  window.addEventListener('touchstart', handler, { capture: true, passive: true });
  window.addEventListener('click', handler, { capture: true, passive: true });
}

export function isBundledVoiceId(id) {
  return !id || BUNDLED_VOICES.some((v) => v.id === id);
}

export function getBundledVoiceProfile(id) {
  if (!id) return BUNDLED_VOICES[0];
  return BUNDLED_VOICES.find((v) => v.id === id) || null;
}

function loadSpriteManifest() {
  if (!spriteManifestPromise) {
    spriteManifestPromise = fetch(SPRITE_MANIFEST_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .catch((err) => {
        spriteManifestPromise = null;
        throw err;
      });
  }
  return spriteManifestPromise;
}

function measureDrift(buffer, expectedFirstPeakSec) {
  try {
    if (!expectedFirstPeakSec || !buffer?.numberOfChannels) return 0;
    const ch = buffer.getChannelData(0);
    const sr = buffer.sampleRate;
    const limit = Math.min(ch.length, Math.floor(sr * 0.45));
    for (let i = 0; i < limit; i++) {
      if (Math.abs(ch[i]) > 0.03) {
        const actual = i / sr;
        const drift = actual - expectedFirstPeakSec;
        return Math.max(-0.06, Math.min(0.08, drift));
      }
    }
  } catch {}
  return 0;
}

export async function preloadBundledVoice(voiceKey = 'nu') {
  if (decodedVoiceCache.has(voiceKey)) return decodedVoiceCache.get(voiceKey);
  const promise = (async () => {
    const ctx = getAudioContext();
    if (!ctx) throw new Error('Web Audio API không khả dụng');
    const manifest = await loadSpriteManifest();
    const meta = manifest?.voices?.[voiceKey];
    if (!meta?.file || !meta?.tokens) throw new Error(`Không tìm thấy gói giọng ${voiceKey}`);
    const res = await fetch(meta.file);
    if (!res.ok) throw new Error(`HTTP ${res.status} (${meta.file})`);
    const arrBuf = await res.arrayBuffer();
    const buffer = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(arrBuf, resolve, reject);
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    });
    const drift = measureDrift(buffer, meta.firstPeakSec);
    return { buffer, tokens: meta.tokens, drift };
  })().catch((err) => {
    decodedVoiceCache.delete(voiceKey);
    throw err;
  });
  decodedVoiceCache.set(voiceKey, promise);
  return promise;
}

export function stopBundledSpeech() {
  playSeqId++;
  for (const t of activeTimers) clearTimeout(t);
  activeTimers = [];
  for (const src of activeSources) {
    try { src.stop(0); } catch {}
    try { src.disconnect(); } catch {}
  }
  activeSources.clear();
}

// ============================================================================
// CHUYỂN SỐ & CÂU TIẾNG VIỆT THÀNH CHUỖI TOKEN ÂM THANH
// ============================================================================

function twoDigitsToTokens(n) {
  if (n < 10) return [`n${n}`];
  if (n === 10) return ['n10'];
  if (n < 20) {
    const u = n % 10;
    return ['n10', u === 5 ? 'lam' : `n${u}`];
  }
  const t = Math.floor(n / 10);
  const u = n % 10;
  const out = [`n${t}`, 'muoi'];
  if (u === 1) out.push('mot_s');
  else if (u === 4) out.push('tu');
  else if (u === 5) out.push('lam');
  else if (u > 0) out.push(`n${u}`);
  return out;
}

function intToViTokens(numStr) {
  const clean = String(numStr || '').replace(/^0+(?=\d)/, '');
  if (!/^\d+$/.test(clean)) return null;
  // Chuỗi có số 0 ở đầu (VD: mã đề 012, SBD 001234) đọc từng chữ số
  if (numStr.length > 1 && numStr.startsWith('0')) {
    return numStr.split('').map((d) => `n${d}`);
  }
  const n = Number(clean);
  if (!Number.isFinite(n) || n > 9999) {
    return clean.split('').map((d) => `n${d}`);
  }
  if (n < 100) return twoDigitsToTokens(n);
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rem = n % 100;
    const out = [`n${h}`, 'tram'];
    if (rem === 0) return out;
    if (rem < 10) return [...out, 'linh', `n${rem}`];
    return [...out, ...twoDigitsToTokens(rem)];
  }
  const th = Math.floor(n / 1000);
  const rem = n % 1000;
  const out = [`n${th}`, 'nghin'];
  if (rem === 0) return out;
  const h = Math.floor(rem / 100);
  const rem2 = rem % 100;
  out.push(`n${h}`, 'tram');
  if (rem2 === 0) return out;
  if (rem2 < 10) out.push('linh', `n${rem2}`);
  else out.push(...twoDigitsToTokens(rem2));
  return out;
}

function numberToViTokens(raw) {
  let s = String(raw || '').trim();
  const out = [];
  if (s.startsWith('-')) {
    out.push('am');
    s = s.slice(1);
  }
  if (s.includes('.') || s.includes(',')) {
    const [intPart, fracPart] = s.split(/[.,]/);
    const intToks = intToViTokens(intPart || '0');
    if (!intToks) return null;
    out.push(...intToks, 'phay');
    if (fracPart && /^\d+$/.test(fracPart)) {
      if (fracPart.length === 1) {
        out.push(`n${fracPart}`);
      } else if (fracPart.length === 2 && !fracPart.startsWith('0')) {
        out.push(...twoDigitsToTokens(Number(fracPart)));
      } else {
        out.push(...fracPart.split('').map((d) => `n${d}`));
      }
    }
    return out;
  }
  const intToks = intToViTokens(s);
  if (!intToks) return null;
  out.push(...intToks);
  return out;
}

const PHRASE_RULES = [
  [/^chưa có mã đề[,]?\s*không đọc được câu sai(?=$|[\s,.;:!?])/i, ['chua_co_ma']],
  [/^xin chào[,]?\s*đây là giọng đọc chấm bài(?=$|[\s,.;:!?])/i, ['xin_chao']],
  [/^cảnh báo[,]?\s*sai mã đề(?=$|[\s,.;:!?])/i, ['canh_bao_ma']],
  [/^không sai câu nào(?=$|[\s,.;:!?])/i, ['khong_sai']],
  [/^điểm phần một(?=$|[\s,.;:!?])/i, ['diem_p1']],
  [/^điểm phần hai(?=$|[\s,.;:!?])/i, ['diem_p2']],
  [/^điểm phần ba(?=$|[\s,.;:!?])/i, ['diem_p3']],
  [/^điểm tự luận(?=$|[\s,.;:!?])/i, ['diem_tl']],
  [/^phần một sai(?=$|[\s,.;:!?])/i, ['phan_1_sai']],
  [/^phần hai sai(?=$|[\s,.;:!?])/i, ['phan_2_sai']],
  [/^phần ba sai(?=$|[\s,.;:!?])/i, ['phan_3_sai']],
  [/^phần một(?=$|[\s,.;:!?])/i, ['phan_1']],
  [/^phần hai(?=$|[\s,.;:!?])/i, ['phan_2']],
  [/^phần ba(?=$|[\s,.;:!?])/i, ['phan_3']],
  [/^tổng điểm(?=$|[\s,.;:!?])/i, ['tong_diem']],
  [/^số báo danh(?=$|[\s,.;:!?])/i, ['sbd']]
];

const SINGLE_WORDS = {
  'câu': 'cau',
  'ý': 'y',
  'đúng': 'dung',
  'sai': 'sai',
  'phẩy': 'phay',
  'âm': 'am',
  'điểm': 'diem',
  'đạt': 'dat',
  'trống': 'trong',
  'không': 'n0',
  'một': 'n1',
  'hai': 'n2',
  'ba': 'n3',
  'bốn': 'n4',
  'năm': 'n5',
  'sáu': 'n6',
  'bảy': 'n7',
  'tám': 'n8',
  'chín': 'n9',
  'mười': 'n10',
  'mươi': 'muoi',
  'mốt': 'mot_s',
  'lăm': 'lam',
  'tư': 'tu',
  'trăm': 'tram',
  'linh': 'linh',
  'nghìn': 'nghin',
  'a': 'a',
  'b': 'b',
  'c': 'c',
  'd': 'd'
};

/**
 * Chuyển 1 câu văn bản chấm bài thành danh sách bước phát:
 * mỗi phần tử là { tok: string } hoặc { pause: number (seconds) }.
 * Trả về null nếu có từ không nằm trong từ điển đóng gói.
 */
export function tokenizeVietnameseText(text) {
  let rest = String(text || '').trim();
  const steps = [];

  while (rest.length > 0) {
    // Bỏ khoảng trắng đầu
    const ws = rest.match(/^\s+/);
    if (ws) {
      rest = rest.slice(ws[0].length);
      continue;
    }
    // Dấu phẩy -> nghỉ ngắn tự nhiên
    if (rest[0] === ',' || rest[0] === ';') {
      if (steps.length) steps.push({ pause: 0.14 });
      rest = rest.slice(1);
      continue;
    }
    // Dấu chấm / chấm than / hỏi cuối câu
    if (rest[0] === '.' || rest[0] === '!' || rest[0] === '?' || rest[0] === ':') {
      rest = rest.slice(1);
      continue;
    }

    // 1. Khớp cụm từ dài trước
    let matchedPhrase = false;
    for (const [regex, toks] of PHRASE_RULES) {
      const m = rest.match(regex);
      if (m) {
        for (const t of toks) steps.push({ tok: t });
        rest = rest.slice(m[0].length);
        matchedPhrase = true;
        break;
      }
    }
    if (matchedPhrase) continue;

    // 2. Khớp số (kể cả số âm, số thập phân)
    const numMatch = rest.match(/^-?\d+(?:[.,]\d+)?/);
    if (numMatch) {
      const toks = numberToViTokens(numMatch[0]);
      if (!toks) return null;
      for (const t of toks) steps.push({ tok: t, tight: true });
      rest = rest.slice(numMatch[0].length);
      continue;
    }

    // 3. Khớp từ đơn
    const wordMatch = rest.match(/^[\p{L}\p{N}]+/u);
    if (wordMatch) {
      const w = wordMatch[0].toLowerCase();
      if (SINGLE_WORDS[w]) {
        steps.push({ tok: SINGLE_WORDS[w] });
        rest = rest.slice(wordMatch[0].length);
        continue;
      }
      // Không nằm trong từ điển -> báo fallback
      return null;
    }

    // Ký tự lạ khác -> bỏ qua
    rest = rest.slice(1);
  }

  return steps.some((s) => s.tok) ? steps : null;
}

/**
 * Phát danh sách câu bằng giọng đóng gói sẵn (Web Audio API).
 * Trả về true nếu đã nhận phát, false nếu cần fallback sang speechSynthesis.
 */
export async function speakBundledItems(items, { profileId = 'bundled:nu', baseRate = 1.0 } = {}) {
  const profile = getBundledVoiceProfile(profileId);
  if (!profile) return false;

  const tokenizedQueue = [];
  for (const item of items) {
    const steps = tokenizeVietnameseText(item.text);
    if (!steps) return false; // có từ ngoài từ điển -> fallback đồng nhất
    tokenizedQueue.push({ steps, pauseAfter: item.pauseAfter ?? 550 });
  }
  if (!tokenizedQueue.length) return true;

  stopBundledSpeech();
  const seq = playSeqId;
  const rate = Math.max(0.5, Math.min(2.0, Math.round(baseRate * profile.rateMul * 100) / 100));

  let voiceData;
  try {
    voiceData = await preloadBundledVoice(profile.voice);
  } catch {
    return false;
  }
  if (seq !== playSeqId) return true;

  const ctx = getAudioContext();
  if (!ctx) return false;
  if (ctx.state === 'suspended') {
    try { await ctx.resume(); } catch {}
  }
  if (seq !== playSeqId) return true;

  const { buffer, tokens, drift } = voiceData;

  const scheduleSentence = (idx) => {
    if (seq !== playSeqId || idx >= tokenizedQueue.length) return;
    const { steps, pauseAfter } = tokenizedQueue[idx];
    let cursor = ctx.currentTime + 0.02;
    let lastEnd = cursor;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.pause) {
        cursor += step.pause / Math.sqrt(rate);
        lastEnd = cursor;
        continue;
      }
      const span = tokens[step.tok];
      if (!span) continue;
      const [rawStart, dur] = span;
      const start = Math.max(0, rawStart + drift);
      const safeDur = Math.min(dur, Math.max(0.05, buffer.duration - start));

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      src.connect(ctx.destination);
      activeSources.add(src);
      src.onended = () => {
        activeSources.delete(src);
        try { src.disconnect(); } catch {}
      };
      src.start(cursor, start, safeDur);

      const playedDur = safeDur / rate;
      // Khoảng nối tự nhiên giữa các từ trong cùng 1 câu
      const nextStep = steps[i + 1];
      const interGap = (step.tight && nextStep?.tight) ? 0.015 : 0.04;
      cursor += playedDur + interGap / Math.sqrt(rate);
      lastEnd = cursor;
    }

    if (idx + 1 < tokenizedQueue.length) {
      const scaledPauseMs = Math.min(1400, Math.max(200, Math.round(pauseAfter / Math.sqrt(rate))));
      const waitMs = Math.max(20, Math.round((lastEnd - ctx.currentTime) * 1000) + scaledPauseMs);
      const timer = setTimeout(() => {
        scheduleSentence(idx + 1);
      }, waitMs);
      activeTimers.push(timer);
    }
  };

  scheduleSentence(0);
  return true;
}
