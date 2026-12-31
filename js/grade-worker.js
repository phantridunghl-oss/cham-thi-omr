// Chấm phiếu ở luồng nền để giao diện không bị đơ
const store = new Map();
let enginePromise = null;
self.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k)
};
self.document = {
  createElement() {
    const canvas = new OffscreenCanvas(1, 1);
    canvas.toDataURL = () => canvas; // đổi sang chuỗi ảnh sau khi chấm xong
    return canvas;
  }
};

self.onmessage = async ({ data: { id, bitmap, template, storage } }) => {
  try {
    for (const [k, v] of storage) store.set(k, v);
    const { processSheetImage } = await (enginePromise || (enginePromise = import('./omr-engine.js')));
    const omr = await processSheetImage(bitmap, template);
    if (omr.warpedDataUrl && typeof omr.warpedDataUrl !== 'string') {
      const blob = await omr.warpedDataUrl.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
      omr.warpedDataUrl = new FileReaderSync().readAsDataURL(blob);
    }
    self.postMessage({ id, omr });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  } finally {
    bitmap.close();
  }
};
