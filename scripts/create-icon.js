const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Generates crisp anti-aliased VoiceDrop icons at multiple sizes:
// - assets/icon.ico (multi-size: 16, 24, 32, 48, 64, 128, 256 — BMP for small sizes + PNG for 256 so NSIS & Explorer always render it)
// - assets/icon.png (512x512 for macOS / Linux / electron-builder)
// - web/public/icons/icon-192.png, icon-512.png, apple-touch-icon.png (180x180)

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function signedDistRoundedRect(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function renderRgba(size, fullBleed = false) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = size / 256;

  const bars = [
    { cx: 56, halfW: 11.5, halfH: 30, alpha: 0.72 },
    { cx: 92, halfW: 11.5, halfH: 60, alpha: 1.0 },
    { cx: 128, halfW: 11.5, halfH: 82, alpha: 1.0 },
    { cx: 164, halfW: 11.5, halfH: 48, alpha: 1.0 },
    { cx: 200, halfW: 10.5, halfH: 22, alpha: 0.72 },
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Map pixel center to 256x256 design space
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;

      let tileCov = 1;
      if (!fullBleed) {
        const tileDist = signedDistRoundedRect(px, py, 128, 128, 114, 114, 52);
        tileCov = clamp(0.5 - tileDist * scale, 0, 1);
      }
      if (tileCov <= 0) continue;

      const t = py / 256;
      let r = 31 + (21 - 31) * t;
      let g = 132 + (104 - 132) * t;
      let b = 97 + (76 - 97) * t;

      let barCov = 0;
      for (const bar of bars) {
        const d = signedDistRoundedRect(px, py, bar.cx, 128, bar.halfW, bar.halfH, bar.halfW);
        const cov = clamp(0.5 - d * scale, 0, 1) * bar.alpha;
        if (cov > barCov) barCov = cov;
      }

      if (barCov > 0) {
        r = r * (1 - barCov) + 250 * barCov;
        g = g * (1 - barCov) + 250 * barCov;
        b = b * (1 - barCov) + 247 * barCov;
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.round(tileCov * 255);
    }
  }
  return rgba;
}

function encodePng(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    const rowOff = y * (size * 4 + 1);
    raw[rowOff] = 0;
    rgba.copy(raw, rowOff + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Standard 32-bit BGRA DIB with AND mask (required for NSIS / older Win32 icon loaders)
function encodeIcoBmp(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // BITMAPINFOHEADER size
  header.writeInt32LE(size, 4); // width
  header.writeInt32LE(size * 2, 8); // height * 2 (XOR + AND masks)
  header.writeUInt16LE(1, 12); // planes
  header.writeUInt16LE(32, 14); // 32 bpp
  header.writeUInt32LE(0, 16); // BI_RGB

  const xorData = Buffer.alloc(size * size * 4);
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andData = Buffer.alloc(andRowBytes * size);

  // DIB rows are bottom-up
  for (let y = 0; y < size; y++) {
    const srcY = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const sIdx = (srcY * size + x) * 4;
      const dIdx = (y * size + x) * 4;
      const r = rgba[sIdx];
      const g = rgba[sIdx + 1];
      const b = rgba[sIdx + 2];
      const a = rgba[sIdx + 3];

      xorData[dIdx] = b;
      xorData[dIdx + 1] = g;
      xorData[dIdx + 2] = r;
      xorData[dIdx + 3] = a;

      if (a < 16) {
        const byteIdx = y * andRowBytes + (x >> 3);
        andData[byteIdx] |= 0x80 >> (x & 7);
      }
    }
  }

  header.writeUInt32LE(xorData.length + andData.length, 20);
  return Buffer.concat([header, xorData, andData]);
}

function buildMultiSizeIco() {
  const bmpSizes = [16, 24, 32, 48, 64, 128];
  const images = [];

  for (const s of bmpSizes) {
    images.push({ size: s, data: encodeIcoBmp(s, renderRgba(s, false)) });
  }
  // 256x256 as compressed PNG inside ICO
  images.push({ size: 256, data: encodePng(256, renderRgba(256, false)) });

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // ICO
  header.writeUInt16LE(images.length, 4);

  const dirEntries = [];
  let offset = 6 + images.length * 16;

  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += img.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...images.map((i) => i.data)]);
}

const root = path.join(__dirname, '..');
const assetsDir = path.join(root, 'assets');
const webIconsDir = path.join(root, 'web', 'public', 'icons');
fs.mkdirSync(assetsDir, { recursive: true });
fs.mkdirSync(webIconsDir, { recursive: true });

// Desktop icons
fs.writeFileSync(path.join(assetsDir, 'icon.ico'), buildMultiSizeIco());
fs.writeFileSync(path.join(assetsDir, 'icon.png'), encodePng(512, renderRgba(512, false)));

// Mobile / PWA icons (full-bleed emerald tile for iOS & Android adaptive/maskable icons)
fs.writeFileSync(path.join(webIconsDir, 'icon-192.png'), encodePng(192, renderRgba(192, true)));
fs.writeFileSync(path.join(webIconsDir, 'icon-512.png'), encodePng(512, renderRgba(512, true)));
fs.writeFileSync(path.join(webIconsDir, 'apple-touch-icon.png'), encodePng(180, renderRgba(180, true)));
fs.writeFileSync(path.join(webIconsDir, 'favicon.png'), encodePng(64, renderRgba(64, false)));

console.log('Generated multi-size assets/icon.ico, assets/icon.png, and web PWA icons.');
