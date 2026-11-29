const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Exact pixel-perfect Web Logo rasterizer matching src/App.tsx (3x3 supersampled anti-aliasing)
// Gradient: #007AFF (bottom-left) -> #30B0C7 (top-right)
// Inner dashed white ring (r=32), crisp stylized 'A', rounded crossbar, top center dot
function renderWebLogoPng(width, height, isMaskable = false) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  const cx = width / 2;
  const cy = height / 2;
  const halfBox = isMaskable ? width * 0.5 : width * 0.475;
  const cornerR = isMaskable ? 0 : width * 0.235;
  const contentMargin = isMaskable ? width * 0.14 : width * 0.04;
  const contentSize = width - contentMargin * 2;
  const ss = 3; // 3x3 supersampling per pixel

  function samplePixel(px, py) {
    // Rounded squircle SDF
    let inBg = true;
    let bgAlpha = 1;
    if (!isMaskable) {
      const qx = Math.abs(px - cx) - (halfBox - cornerR);
      const qy = Math.abs(py - cy) - (halfBox - cornerR);
      const dist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;
      if (dist > 0.7) return [0, 0, 0, 0];
      if (dist > -0.7) {
        bgAlpha = Math.max(0, Math.min(1, 0.7 - dist));
      }
      inBg = bgAlpha > 0;
    }
    if (!inBg) return [0, 0, 0, 0];

    // Linear gradient from bottom-left (#007AFF) to top-right (#30B0C7)
    const u = Math.max(0, Math.min(1, px / width));
    const v = Math.max(0, Math.min(1, py / height));
    const grad = Math.max(0, Math.min(1, (u + (1 - v)) * 0.5));
    let r = 0 * (1 - grad) + 48 * grad;
    let g = 122 * (1 - grad) + 176 * grad;
    let b = 255 * (1 - grad) + 199 * grad;

    // SVG viewBox 0..100 mapped inside content area
    const sx = ((px - contentMargin) / contentSize) * 100;
    const sy = ((py - contentMargin) / contentSize) * 100;

    // 1. Subtle dashed circle: cx=50, cy=50, r=32, strokeWidth=2.5, opacity=0.22, dash="6 4"
    const dxC = sx - 50;
    const dyC = sy - 50;
    const distC = Math.hypot(dxC, dyC);
    if (Math.abs(distC - 32) <= 1.25) {
      let angle = Math.atan2(dyC, dxC);
      if (angle < 0) angle += Math.PI * 2;
      const arcLen = angle * 32;
      if (arcLen % 10 < 6) {
        const aRing = 0.22;
        r = r * (1 - aRing) + 255 * aRing;
        g = g * (1 - aRing) + 255 * aRing;
        b = b * (1 - aRing) + 255 * aRing;
      }
    }

    // 2. Crisp stylized 'A': M50 28 L68 68 H58 L50 48 L42 68 H32 L50 28 Z
    let isWhite = false;
    if (sy >= 28 && sy <= 68) {
      const outerHW = (18 * (sy - 28)) / 40;
      const absDx = Math.abs(sx - 50);
      if (absDx <= outerHW) {
        if (sy < 48) {
          isWhite = true;
        } else {
          const innerHW = (8 * (sy - 48)) / 20;
          if (absDx >= innerHW) {
            isWhite = true;
          }
        }
      }
    }

    // 3. Crossbar: M45 58 H55, strokeWidth=3.5, round caps
    const clampedX = Math.max(45, Math.min(55, sx));
    if (Math.hypot(sx - clampedX, sy - 58) <= 1.75) {
      isWhite = true;
    }

    // 4. Apex dot: cx=50, cy=42, r=3
    if (Math.hypot(sx - 50, sy - 42) <= 3.0) {
      isWhite = true;
    }

    if (isWhite) {
      r = 255;
      g = 255;
      b = 255;
    }

    return [r, g, b, bgAlpha * 255];
  }

  for (let y = 0; y < height; y++) {
    const rowOffset = y * (width * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < width; x++) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const [sr, sg, sb, sa] = samplePixel(x + (sx + 0.5) / ss, y + (sy + 0.5) / ss);
          accR += sr * sa;
          accG += sg * sa;
          accB += sb * sa;
          accA += sa;
        }
      }
      const pxOffset = rowOffset + 1 + x * 4;
      const samples = ss * ss;
      if (accA > 0) {
        raw[pxOffset] = Math.min(255, Math.round(accR / accA));
        raw[pxOffset + 1] = Math.min(255, Math.round(accG / accA));
        raw[pxOffset + 2] = Math.min(255, Math.round(accB / accA));
        raw[pxOffset + 3] = Math.min(255, Math.round(accA / samples));
      }
    }
  }

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 6;

  const makeChunk = (type, dataBuf) => {
    const chunk = Buffer.concat([Buffer.from(type), dataBuf]);
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(dataBuf.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(zlib.crc32(chunk), 0);
    return Buffer.concat([lenBuf, chunk, crcBuf]);
  };

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdrData),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function buildWebMatchedIco() {
  // Include full multi-resolution frames starting with 256x256 (required by electron-builder & Windows Explorer)
  const sizes = [256, 128, 64, 48, 32, 16];
  const frames = sizes.map((sz) => ({
    width: sz,
    height: sz,
    buf: renderWebLogoPng(sz, sz, false)
  }));

  const count = frames.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  let offset = 6 + 16 * count;
  const dirEntries = [];
  const imageBuffers = [];

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(frame.width >= 256 ? 0 : frame.width, 0);
    entry.writeUInt8(frame.height >= 256 ? 0 : frame.height, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.buf.length, 8);
    entry.writeUInt32LE(offset, 12);

    dirEntries.push(entry);
    imageBuffers.push(frame.buf);
    offset += frame.buf.length;
  }

  return Buffer.concat([header, ...dirEntries, ...imageBuffers]);
}

function syncAllBrandIcons() {
  const icoBuffer = buildWebMatchedIco();
  const png512 = renderWebLogoPng(512, 512, false);
  const png256 = renderWebLogoPng(256, 256, false);
  const png192 = renderWebLogoPng(192, 192, false);
  const png180 = renderWebLogoPng(180, 180, false);
  const png128 = renderWebLogoPng(128, 128, false);
  const png32 = renderWebLogoPng(32, 32, false);
  const pngMaskable512 = renderWebLogoPng(512, 512, true);

  const icoTargets = [
    path.join(__dirname, 'electron', 'resources', 'icon.ico'),
    path.join(__dirname, 'src-tauri', 'icons', 'icon.ico'),
    path.join(__dirname, 'public', 'favicon.ico'),
    path.join(__dirname, 'public', 'arka_logo.ico'),
    path.join(__dirname, 'src', 'assets', 'images', 'arka_logo.ico')
  ];

  for (const dest of icoTargets) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, icoBuffer);
  }

  const pngTargets = [
    [path.join(__dirname, 'electron', 'resources', 'icon.png'), png512],
    [path.join(__dirname, 'src-tauri', 'icons', 'icon.png'), png512],
    [path.join(__dirname, 'src-tauri', 'icons', '128x128@2x.png'), png256],
    [path.join(__dirname, 'src-tauri', 'icons', '128x128.png'), png128],
    [path.join(__dirname, 'src-tauri', 'icons', '32x32.png'), png32],
    [path.join(__dirname, 'public', 'pwa-512x512.png'), png512],
    [path.join(__dirname, 'public', 'pwa-maskable-512x512.png'), pngMaskable512],
    [path.join(__dirname, 'public', 'pwa-192x192.png'), png192],
    [path.join(__dirname, 'public', 'apple-touch-icon.png'), png180],
    [path.join(__dirname, 'public', 'arka_logo.png'), png512],
    [path.join(__dirname, 'src', 'assets', 'images', 'arka_logo.png'), png512]
  ];

  for (const [dest, buf] of pngTargets) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }

  console.log('[ICON SYNC] All Web, PWA, Electron (>=256x256), and Tauri icons synced with exact Web brand logo.');
}

if (require.main === module) {
  syncAllBrandIcons();
}

module.exports = { renderWebLogoPng, buildWebMatchedIco, syncAllBrandIcons };
