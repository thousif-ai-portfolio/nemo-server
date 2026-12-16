// Draws the app icon, adaptive icon, splash and notification icon from one Nemo drawing.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFileSync } from 'node:fs';
const body = 'M100 22c10-1 13-12 23-9-1 6-6 9-10 11 36 6 59 37 59 74 0 50-30 79-72 79s-72-29-72-79c0-41 29-75 72-76z';
const nemo = `<defs><radialGradient id="b" cx="0.36" cy="0.24" r="0.85"><stop offset="0" stop-color="#B5F5E3"/><stop offset="0.45" stop-color="#5FD9BE"/><stop offset="1" stop-color="#27A68F"/></radialGradient></defs>
<g transform="rotate(38 27 134)"><ellipse cx="27" cy="134" rx="10" ry="17" fill="#3CC4A8"/></g><ellipse cx="184" cy="84" rx="11" ry="21" fill="#3CC4A8" transform="rotate(38 184 84)"/>
<ellipse cx="78" cy="178" rx="19" ry="11" fill="#2AAE96"/><ellipse cx="122" cy="178" rx="19" ry="11" fill="#2AAE96"/><path d="${body}" fill="url(#b)"/>
<path d="M52 72c6-20 22-34 42-37 7-1 8 6 2 8-16 5-27 16-33 31-3 7-13 5-11-2z" fill="#fff" opacity=".5"/><ellipse cx="61" cy="117" rx="11" ry="7.5" fill="#FFA592" opacity=".95"/><ellipse cx="139" cy="117" rx="11" ry="7.5" fill="#FFA592" opacity=".95"/>
<g stroke="#0B3B3C" stroke-width="4" stroke-linecap="round" fill="none"><path d="M65 73c4-5 11-6 16-3"/><path d="M119 70c5-3 12-2 16 3"/></g><path d="M89 119c3 14 20 14 23 0z" fill="#A8341D" stroke="#0B3B3C" stroke-width="4" stroke-linejoin="round"/>
${[75, 125].map((x) => `<ellipse cx="${x}" cy="98" rx="12.5" ry="15" fill="#0A2E30"/><circle cx="${x + 4}" cy="92" r="5" fill="#fff"/><circle cx="${x - 4}" cy="104" r="2.5" fill="#fff" opacity=".8"/>`).join('')}`;
const flat = `<path d="${body}" fill="#fff"/>`;
async function draw(file: string, size: number, art: string, scale: number, background?: string) {
  const c = createCanvas(size, size), g = c.getContext('2d');
  if (background) { g.fillStyle = background; g.fillRect(0, 0, size, size); }
  if (file === 'icon.png') { g.fillStyle = '#2FB8A0'; g.beginPath(); g.moveTo(0, size * 0.7); g.bezierCurveTo(size * 0.25, size * 0.62, size * 0.3, size * 0.78, size * 0.5, size * 0.7); g.bezierCurveTo(size * 0.7, size * 0.62, size * 0.75, size * 0.78, size, size * 0.7); g.lineTo(size, size); g.lineTo(0, size); g.fill(); }
  const w = size * scale, img = await loadImage(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}" viewBox="0 0 200 200">${art}</svg>`));
  if (art === flat) { g.drawImage(img, (size - w) / 2, (size - w) / 2, w, w); g.globalCompositeOperation = 'destination-out'; for (const x of [75, 125]) { g.beginPath(); g.ellipse((size - w) / 2 + (x / 200) * w, (size - w) / 2 + 0.49 * w, 0.065 * w, 0.08 * w, 0, 0, 7); g.fill(); } }
  else g.drawImage(img, (size - w) / 2, (size - w) / 2, w, w);
  writeFileSync(new URL(`../../app/assets/${file}`, import.meta.url), c.toBuffer('image/png'));
}
await draw('icon.png', 1024, nemo, 0.8, '#0B3B3C');
await draw('android-icon-foreground.png', 1024, nemo, 0.56);
await draw('android-icon-monochrome.png', 1024, flat, 0.56);
await draw('splash-icon.png', 512, nemo, 0.95);
await draw('favicon.png', 64, nemo, 1);
await draw('notification-icon.png', 96, flat, 1);
