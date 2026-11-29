/**
 * Pure client-side Canvas image optimizer (100% offline, zero external dependencies).
 * Compresses menu item photos and receipt logos into compact WebP/JPEG/PNG data URLs
 * so large phone/camera uploads (2-5 MB) never bloat IndexedDB, PostgreSQL, or backups.
 */

export interface ImageCompressOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
  preserveTransparency?: boolean;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(file);
  });
}

function encodeCanvasCompact(
  canvas: HTMLCanvasElement,
  quality: number,
  preserveTransparency: boolean
): string {
  // Prefer WebP when supported (typically 25-45% smaller than JPEG & supports transparency!)
  try {
    const webpUrl = canvas.toDataURL('image/webp', quality);
    if (webpUrl && webpUrl.startsWith('data:image/webp')) {
      return webpUrl;
    }
  } catch {
    // Ignore unsupported WebP encoders
  }

  if (preserveTransparency) {
    return canvas.toDataURL('image/png');
  }
  return canvas.toDataURL('image/jpeg', quality);
}

export async function compressDataUrlIfOversized(
  dataUrl: string,
  options: ImageCompressOptions = {}
): Promise<string> {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return dataUrl;
  }
  if (typeof document === 'undefined') {
    return dataUrl;
  }

  // Already tiny (< 24 KB Base64) -> keep as-is unless dimensions might be huge SVG? Skip SVG!
  if (dataUrl.startsWith('data:image/svg+xml') || dataUrl.length <= 24 * 1024) {
    return dataUrl;
  }

  const maxWidth = options.maxWidth ?? 320;
  const maxHeight = options.maxHeight ?? 320;
  const quality = options.quality ?? 0.72;
  const preserveTransparency = Boolean(options.preserveTransparency);

  try {
    const img = await loadHtmlImage(dataUrl);
    const origW = img.naturalWidth || img.width || maxWidth;
    const origH = img.naturalHeight || img.height || maxHeight;

    const scale = Math.min(1, maxWidth / origW, maxHeight / origH);
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;

    if (!preserveTransparency) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = encodeCanvasCompact(canvas, quality, preserveTransparency);
    return compressed.length < dataUrl.length ? compressed : dataUrl;
  } catch {
    return dataUrl;
  }
}

export async function compressImageFileToDataUrl(
  file: File,
  options: ImageCompressOptions = {}
): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  if (rawDataUrl.startsWith('data:image/svg+xml')) {
    return rawDataUrl;
  }

  const maxWidth = options.maxWidth ?? 320;
  const maxHeight = options.maxHeight ?? 320;
  const quality = options.quality ?? 0.72;
  const preserveTransparency = Boolean(options.preserveTransparency);

  try {
    const img = await loadHtmlImage(rawDataUrl);
    const origW = img.naturalWidth || img.width || maxWidth;
    const origH = img.naturalHeight || img.height || maxHeight;

    const scale = Math.min(1, maxWidth / origW, maxHeight / origH);
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;

    if (!preserveTransparency) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = encodeCanvasCompact(canvas, quality, preserveTransparency);
    return compressed.length < rawDataUrl.length ? compressed : rawDataUrl;
  } catch {
    return rawDataUrl;
  }
}
