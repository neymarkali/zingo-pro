// Generates the app's launcher icons, adaptive-icon foregrounds and splash screens from one
// master PNG, so every density stays consistent. Run: node scripts/make-assets.mjs
import sharp from "sharp";
import fs from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const RES = path.join(ROOT, "android/app/src/main/res");
const SRC = path.join(ROOT, "assets/icon-1024.png");
const NAVY = "#0a1224";

const LAUNCHER = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
const SPLASH = {
  drawable: [480, 320],
  "drawable-land-mdpi": [480, 320],
  "drawable-land-hdpi": [800, 480],
  "drawable-land-xhdpi": [1280, 720],
  "drawable-land-xxhdpi": [1600, 960],
  "drawable-land-xxxhdpi": [1920, 1280],
  "drawable-port-mdpi": [320, 480],
  "drawable-port-hdpi": [480, 800],
  "drawable-port-xhdpi": [720, 1280],
  "drawable-port-xxhdpi": [960, 1600],
  "drawable-port-xxxhdpi": [1280, 1920],
};

const circleMask = (size) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`
  );

const roundSquare = (size, radius) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`
  );

const splashBg = (w, h, ringR) => {
  const cx = w / 2, cy = h * 0.44;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs>
      <radialGradient id="bg" cx="50%" cy="34%" r="78%">
        <stop offset="0%" stop-color="#1a2a44"/>
        <stop offset="52%" stop-color="#0c1626"/>
        <stop offset="100%" stop-color="#05080f"/>
      </radialGradient>
      <radialGradient id="warm" cx="50%" cy="44%" r="42%">
        <stop offset="0%" stop-color="#ffd86b" stop-opacity="0.18"/>
        <stop offset="100%" stop-color="#ffd86b" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#fff6cf" stop-opacity="0.85"/>
        <stop offset="55%" stop-color="#ffd86b" stop-opacity="0.45"/>
        <stop offset="100%" stop-color="#b8862b" stop-opacity="0.15"/>
      </linearGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#bg)"/>
    <ellipse cx="${cx}" cy="${cy}" rx="${ringR * 2.1}" ry="${ringR * 2.1}" fill="url(#warm)"/>
    <circle cx="${cx}" cy="${cy}" r="${ringR}" fill="none" stroke="url(#gold)" stroke-width="${Math.max(1, w / 540)}"/>
    <circle cx="${cx}" cy="${cy}" r="${ringR * 1.28}" fill="none" stroke="#ffd86b" stroke-opacity="0.10" stroke-width="1"/>
  </svg>`);
};

async function main() {
  const meta = await sharp(SRC).metadata();
  if (!meta.width || meta.width < 512) throw new Error("icon-1024.png must be at least 512px");
  const master = await sharp(SRC).resize(1024, 1024, { fit: "cover" }).png().toBuffer();

  // ---- launcher icons (legacy square + round) ----
  for (const [d, size] of Object.entries(LAUNCHER)) {
    const dir = path.join(RES, `mipmap-${d}`);
    const square = await sharp(master).resize(size, size).png().toBuffer();
    await sharp(square).toFile(path.join(dir, "ic_launcher.png"));
    await sharp(square)
      .composite([{ input: circleMask(size), blend: "dest-in" }])
      .png()
      .toFile(path.join(dir, "ic_launcher_round.png"));

    // adaptive foreground: 108dp canvas, artwork inside the 66% safe zone
    const canvas = Math.round(size * 2.25);
    const art = Math.round(canvas * 0.62);
    const inner = await sharp(master).resize(art, art).png().toBuffer();
    await sharp({ create: { width: canvas, height: canvas, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: inner, left: Math.round((canvas - art) / 2), top: Math.round((canvas - art) / 2) }])
      .png()
      .toFile(path.join(dir, "ic_launcher_foreground.png"));
  }

  // ---- splash screens for every orientation bucket ----
  for (const [dirName, [w, h]] of Object.entries(SPLASH)) {
    const ringR = Math.round(Math.min(w, h) * 0.3);
    const iconSize = Math.round(Math.min(w, h) * 0.34);
    const icon = await sharp(master)
      .resize(iconSize, iconSize)
      .composite([{ input: roundSquare(iconSize, Math.round(iconSize * 0.26)), blend: "dest-in" }])
      .png()
      .toBuffer();
    await sharp(splashBg(w, h, ringR))
      .composite([{ input: icon, left: Math.round((w - iconSize) / 2), top: Math.round(h * 0.44 - iconSize / 2) }])
      .png()
      .toFile(path.join(RES, dirName, "splash.png"));
  }

  // ---- notification icon: white ZINGO mark with transparent background (Android
  // shows only the alpha shape, tinted by the app's gold accent) ----
  const STAT = { mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 };
  const src = await sharp(SRC).resize(1024, 1024, { fit: "cover" }).raw().toBuffer({ resolveWithObject: true });
  const raw = src.data, ch = src.info.channels;
  let minX = 1024, minY = 1024, maxX = 0, maxY = 0;
  const silhouette = Buffer.alloc(1024 * 1024 * 4);
  for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
    const i = (y * 1024 + x) * ch;
    const lum = 0.299 * raw[i] + 0.587 * raw[i + 1] + 0.114 * raw[i + 2];
    const a = lum < 70 ? 0 : lum > 150 ? 255 : Math.round(((lum - 70) * 255) / 80);
    if (!a) continue;
    const o = (y * 1024 + x) * 4;
    silhouette[o] = 255; silhouette[o + 1] = 255; silhouette[o + 2] = 255; silhouette[o + 3] = a;
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const side = Math.max(bw, bh), pad = Math.round(side * 0.06);
  const box = side + 2 * pad;
  const mark = await sharp(silhouette, { raw: { width: 1024, height: 1024, channels: 4 } })
    .extract({ left: minX, top: minY, width: bw, height: bh })
    .extend({ top: pad + Math.round((side - bh) / 2), bottom: pad + Math.round((side - bh) / 2), left: pad + Math.round((side - bw) / 2), right: pad + Math.round((side - bw) / 2), background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png().toBuffer();
  for (const [d, size] of Object.entries(STAT)) {
    const dir = path.join(RES, `drawable-${d}`);
    await fs.mkdir(dir, { recursive: true });
    await sharp(mark).resize(size, size).png().toFile(path.join(dir, "ic_stat_icon.png"));
  }

  // ---- in-app copies (boot screen + browser tab) ----
  await sharp(master).resize(192, 192).png().toFile(path.join(ROOT, "www/assets/icon.png"));
  await sharp(master).resize(512, 512).png().toFile(path.join(ROOT, "assets/icon-512.png"));
  console.log("icons + splash written for", Object.keys(LAUNCHER).length, "densities and", Object.keys(SPLASH).length, "splash buckets");
}

await main();
