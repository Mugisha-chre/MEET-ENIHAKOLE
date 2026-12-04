import { Resvg } from "@resvg/resvg-js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveIjamboBackground } from "../shared/ijamboBackgrounds.js";
import { IJAMBO_OG_IMAGE_WIDTH, type SharePost } from "./ijamboShareData.js";

// The Ijambo card is a 9:16 stage (same as the in-app post card), so the share image uses the same shape and the same layer coordinates.
const WIDTH = 1080;
const HEIGHT = 1920;
// The share image is a 3:4 canvas; the whole 9:16 card is scaled to fit inside it (nothing is cropped) and the background fills the rest.
const CANVAS_HEIGHT = 1440;
const CARD_SCALE = CANVAS_HEIGHT / HEIGHT;
const CARD_OFFSET_X = (WIDTH - WIDTH * CARD_SCALE) / 2;
const xml = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;")
  .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const validColor = (value: string, fallback: string) => /^#[\da-f]{6}$/i.test(value) ? value : fallback;
function wrapWords(value: string, max: number): string[] {
  const words = String(value || "").trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length > max && line) { lines.push(line); line = word; }
    else line = next;
  }
  if (line) lines.push(line);
  return lines.slice(0, 7);
}
// Wraps like the browser does for a layer (82% wide box, pre-wrap): explicit line breaks are kept, long lines wrap by measured width.
function wrapByWidth(value: string, size: number, maxWidth: number, ratio: number): string[] {
  const maxChars = Math.max(6, Math.floor(maxWidth / (size * ratio)));
  const out: string[] = [];
  for (const paragraph of String(value || "").split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = "";
    for (let word of words) {
      while (word.length > maxChars) { if (line) { out.push(line); line = ""; } out.push(word.slice(0, maxChars)); word = word.slice(maxChars); }
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxChars && line) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
  }
  return out.slice(0, 14);
}
function splitCssLayers(value: string): string[] {
  const parts: string[] = []; let depth = 0; let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "(") depth += 1;
    else if (value[i] === ")") depth = Math.max(0, depth - 1);
    else if (value[i] === "," && depth === 0) { parts.push(value.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}
function splitGradientArgs(value: string): string[] {
  const parts: string[] = []; let depth = 0; let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] === "(") depth += 1;
    else if (value[i] === ")") depth = Math.max(0, depth - 1);
    else if (value[i] === "," && depth === 0) { parts.push(value.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(value.slice(start).trim());
  return parts.filter(Boolean);
}
// 1 CSS px of the in-app card (about 390px wide) in share-image units.
const PX = WIDTH / 390;
type ParsedStop = { color: string; opacity: number; offsets: Array<{ value: number; unit: "%" | "px" }> };
function parseColor(raw: string): { color: string; opacity: number; transparent: boolean } | null {
  const m = raw.match(/(#[\da-f]{3,8}\b|transparent|white|black)/i);
  if (!m) return null;
  const c = m[1]!.toLowerCase();
  if (c === "transparent") return { color: "#000000", opacity: 0, transparent: true };
  if (c === "white") return { color: "#ffffff", opacity: 1, transparent: false };
  if (c === "black") return { color: "#000000", opacity: 1, transparent: false };
  const h = c.slice(1);
  if (h.length === 3 || h.length === 4) {
    const full = h.split("").map((ch) => ch + ch).join("");
    return { color: `#${full.slice(0, 6)}`, opacity: h.length === 4 ? parseInt(full.slice(6, 8), 16) / 255 : 1, transparent: false };
  }
  if (h.length === 6) return { color: `#${h}`, opacity: 1, transparent: false };
  if (h.length === 8) return { color: `#${h.slice(0, 6)}`, opacity: parseInt(h.slice(6, 8), 16) / 255, transparent: false };
  return null;
}
function parseStop(raw: string): (ParsedStop & { transparent: boolean }) | null {
  const token = raw.trim();
  const parsed = parseColor(token);
  if (!parsed) return null;
  const rest = token.replace(/(#[\da-f]{3,8}\b|transparent|white|black)/i, " ");
  const offsets = [...rest.matchAll(/(-?\d*\.?\d+)\s*(%|px)?/g)].slice(0, 2).map((m) => ({ value: Number(m[1]), unit: (m[2] === "px" ? "px" : "%") as "%" | "px" }));
  return { color: parsed.color, opacity: parsed.opacity, transparent: parsed.transparent, offsets };
}
// Turns CSS colour stops into SVG stops. `length` is the CSS gradient-ray length in share units, used to convert px stops.
// CSS blends in premultiplied alpha, so a `transparent` stop takes the colour of its neighbour (only the opacity fades).
function stopsToSvg(args: string[], length: number): string {
  const parsed = args.map(parseStop).filter((item): item is NonNullable<typeof item> => Boolean(item));
  if (!parsed.length) return "";
  const flat: Array<{ color: string; opacity: number; transparent: boolean; offset: number | null }> = [];
  for (const stop of parsed) {
    if (!stop.offsets.length) flat.push({ color: stop.color, opacity: stop.opacity, transparent: stop.transparent, offset: null });
    for (const o of stop.offsets) flat.push({ color: stop.color, opacity: stop.opacity, transparent: stop.transparent, offset: o.unit === "%" ? o.value / 100 : (o.value * PX) / Math.max(1, length) });
  }
  if (flat[0]!.offset === null) flat[0]!.offset = 0;
  if (flat[flat.length - 1]!.offset === null) flat[flat.length - 1]!.offset = 1;
  for (let i = 0; i < flat.length; i += 1) {
    if (flat[i]!.offset !== null) continue;
    let a = i - 1; let b = i + 1;
    while (flat[b]!.offset === null) b += 1;
    const span = b - a; for (let k = i; k < b; k += 1) flat[k]!.offset = flat[a]!.offset! + (flat[b]!.offset! - flat[a]!.offset!) * ((k - a) / span);
  }
  let max = 0;
  for (const stop of flat) { stop.offset = Math.max(max, stop.offset!); max = stop.offset; }
  for (let i = 0; i < flat.length; i += 1) {
    if (!flat[i]!.transparent) continue;
    const neighbour = flat.slice(0, i).reverse().find((x) => !x.transparent) || flat.slice(i + 1).find((x) => !x.transparent);
    if (neighbour) flat[i]!.color = neighbour.color;
  }
  return flat.map((stop) => `<stop offset="${Math.min(1, stop.offset!)}" stop-color="${stop.color}" stop-opacity="${stop.opacity}"/>`).join("");
}
// Gradients are laid out against the 1080x1920 card exactly like the browser does (farthest-corner radius, CSS gradient-line length),
// so the share image has the same lighting as the post.
function gradientSvg(value: string): { defs: string[]; paints: string[] } {
  const defs: string[] = []; const paints: string[] = [];
  const W = WIDTH; const H = HEIGHT;
  splitCssLayers(value).forEach((layer, index) => {
    const match = layer.match(/^(radial-gradient|linear-gradient|repeating-linear-gradient)\((.*)\)$/i);
    if (!match) return;
    const kind = match[1]!.toLowerCase(); const args = splitGradientArgs(match[2]!);
    const id = `g${index}`;
    const rect = `<rect x="${-CARD_OFFSET_X / CARD_SCALE - 2}" width="${W + (CARD_OFFSET_X / CARD_SCALE + 2) * 2}" height="${H}" fill="url(#${id})"/>`;
    if (kind === "radial-gradient") {
      let shape: "circle" | "ellipse" = "ellipse"; let cx = W / 2; let cy = H / 2;
      const first = args[0] || "";
      if (/^(circle|ellipse)\b/i.test(first) || /\bat\b/i.test(first)) {
        args.shift();
        if (/^circle/i.test(first)) shape = "circle";
        const position = first.match(/at\s+([\d.]+%|left|center|right)\s+([\d.]+%|top|center|bottom)/i);
        if (position) {
          const px = position[1]!.toLowerCase(); const py = position[2]!.toLowerCase();
          cx = px.endsWith("%") ? (parseFloat(px) / 100) * W : px === "left" ? 0 : px === "right" ? W : W / 2;
          cy = py.endsWith("%") ? (parseFloat(py) / 100) * H : py === "top" ? 0 : py === "bottom" ? H : H / 2;
        }
      }
      const dx = Math.max(cx, W - cx); const dy = Math.max(cy, H - cy);
      const rx = shape === "circle" ? Math.hypot(dx, dy) : dx * Math.SQRT2; const ry = shape === "circle" ? Math.hypot(dx, dy) : dy * Math.SQRT2;
      const stops = stopsToSvg(args, rx); if (!stops) return;
      defs.push(`<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(${cx} ${cy}) scale(${rx} ${ry})">${stops}</radialGradient>`);
      paints.push(rect);
      return;
    }
    let deg = 180;
    if (/^(?:-?\d+(?:\.\d+)?deg|to\s+)/i.test(args[0] || "")) {
      const direction = args.shift() || "";
      const to = direction.toLowerCase().match(/to\s+(top|bottom|left|right)(?:\s+(top|bottom|left|right))?/);
      if (to) {
        const key = [to[1], to[2]].filter(Boolean).sort().join(" ");
        deg = ({ top: 0, right: 90, bottom: 180, left: 270, "right top": 45, "bottom right": 135, "bottom left": 225, "left top": 315 } as Record<string, number>)[key] ?? 180;
      } else deg = Number(direction.match(/-?\d+(?:\.\d+)?/)?.[0] || 180);
    }
    const rad = (deg * Math.PI) / 180; const vx = Math.sin(rad); const vy = -Math.cos(rad);
    const length = Math.abs(W * Math.sin(rad)) + Math.abs(H * Math.cos(rad));
    const mx = W / 2; const my = H / 2;
    if (kind === "repeating-linear-gradient") {
      const parsed = args.map(parseStop).filter((item): item is NonNullable<typeof item> => Boolean(item));
      const last = parsed[parsed.length - 1]; const period = Math.max(2, ((last?.offsets[last.offsets.length - 1]?.value) || 20) * PX);
      const bands = parsed.flatMap((stop) => stop.offsets.length >= 2 && !stop.transparent && stop.opacity > 0 ? [{ from: stop.offsets[0]!.value * PX, to: stop.offsets[1]!.value * PX, color: stop.color, opacity: stop.opacity }] : []);
      if (!bands.length) return;
      const band = bands.map((b) => `<rect x="${b.from}" y="0" width="${Math.max(.8, b.to - b.from)}" height="${period}" fill="${b.color}" fill-opacity="${b.opacity}"/>`).join("");
      defs.push(`<pattern id="${id}" patternUnits="userSpaceOnUse" x="${mx - vx * length / 2}" y="${my - vy * length / 2}" width="${period}" height="${period}" patternTransform="rotate(${deg - 90} ${mx - vx * length / 2} ${my - vy * length / 2})">${band}</pattern>`);
      paints.push(rect);
      return;
    }
    const stops = stopsToSvg(args, length); if (!stops) return;
    defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${mx - (vx * length) / 2}" y1="${my - (vy * length) / 2}" x2="${mx + (vx * length) / 2}" y2="${my + (vy * length) / 2}">${stops}</linearGradient>`);
    paints.push(rect);
  });
  return { defs, paints };
}
// In-app artwork drawn with the same geometry as the post card (IjamboBackgroundArt + the .ij-art CSS), in 390-wide card units.
function cardArt(art: string | undefined, accent: string, backgroundId: string): string {
  const color = validColor(accent, "#d7b77d");
  const HP = HEIGHT / PX; // card height in CSS px
  const seed = Number(backgroundId.slice(-3)) || 1;
  const scene = (inner: string) => `<g transform="scale(${WIDTH / 390} ${HEIGHT / 800})">${inner}</g>`;
  if (art === "glow") {
    const ring = (cx: number, cy: number, r: number) => `<circle cx="${cx * PX}" cy="${cy * PX}" r="${r * PX}" fill="none" stroke="rgb(221,189,131)" stroke-opacity=".15" stroke-width="${PX}"/>`;
    return `${ring(390 + 190 - 210, -90 + 210, 210)}${ring(-120 + 130, HP - 140 - 130, 130)}<text x="${22 * PX}" y="${(HP * .12 + 150 * .866) * PX}" font-family="Lora, serif" font-size="${150 * PX}" font-weight="600" fill="rgb(221,189,131)" fill-opacity=".17">\u201C</text>`;
  }
  if (art === "frame") {
    const x = 22 * PX; const y = 70 * PX; const w = (390 - 78 - 22) * PX; const h = (HP - 70 - 215) * PX;
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${26 * PX}" fill="none" stroke="#a77935" stroke-opacity=".45" stroke-width="${1.5 * PX}"/><rect x="${x + 6 * PX}" y="${y + 6 * PX}" width="${w - 12 * PX}" height="${h - 12 * PX}" rx="${21 * PX}" fill="none" stroke="#a77935" stroke-opacity=".25" stroke-width="${PX}"/><g transform="translate(${x + 22 * PX} ${y + 26 * PX}) scale(${22 * PX / 26} ${30 * PX / 36})"><path d="M10 0h6v10h10v6H16v20h-6V16H0v-6h10z" fill="#a77935"/></g>`;
  }
  if (art === "sunrise") {
    const k = Math.max(WIDTH / 390, HEIGHT / 800);
    return `<g transform="translate(${(WIDTH - 390 * k) / 2} ${HEIGHT - 800 * k}) scale(${k})"><circle cx="195" cy="470" r="150" fill="#ffe3a6" opacity=".18"/><circle cx="195" cy="470" r="104" fill="#ffe3a6" opacity=".22"/><circle cx="195" cy="470" r="66" fill="#fff3cf" opacity=".96"/><path d="M-400 505 H0 Q90 445 190 495 T390 475 H790 V800 H-400z" fill="#6b2a45"/><path d="M-400 545 H0 Q110 495 220 540 T390 515 H790 V800 H-400z" fill="#4a1e2c"/><path d="M-400 595 H0 Q130 555 250 590 T390 575 H790 V800 H-400z" fill="#2a0f1b"/></g><linearGradient id="sunShade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${HEIGHT}"><stop offset="0" stop-color="#0a050a" stop-opacity=".45"/><stop offset=".25" stop-color="#0a050a" stop-opacity="0"/><stop offset=".38" stop-color="#0e060a" stop-opacity="0"/><stop offset=".82" stop-color="#0e060a" stop-opacity=".9"/></linearGradient><rect x="-400" width="${WIDTH + 800}" height="${HEIGHT}" fill="url(#sunShade)"/>`;
  }
  if (art === "stars") {
    const stars: Array<[number, number, number, string]> = [[1.5, 12, 18, "#fff"], [1, 28, 8, "#fff"], [1.5, 44, 24, "#ffe9b8"], [1, 63, 14, "#fff"], [2, 82, 30, "#fff"], [1, 90, 10, "#fff"], [1, 20, 40, "#fff"], [1.5, 74, 46, "#ffe9b8"], [1, 8, 60, "#fff"], [1, 52, 52, "#fff"]];
    const dots = stars.map(([size, x, y, c], i) => `<radialGradient id="st${i}" gradientUnits="userSpaceOnUse" cx="${x / 100 * WIDTH}" cy="${y / 100 * HEIGHT}" r="${size * PX}"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient><circle cx="${x / 100 * WIDTH}" cy="${y / 100 * HEIGHT}" r="${size * PX}" fill="url(#st${i})"/>`).join("");
    const mx = (390 - 70 - 23) * PX; const my = (76 + 23) * PX; const mr = 23 * PX;
    return `${dots}<defs><filter id="moonGlow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="${11 * PX}"/></filter><clipPath id="moonClip"><circle cx="${mx}" cy="${my}" r="${mr}"/></clipPath></defs><g opacity=".95"><circle cx="${mx}" cy="${my}" r="${mr + 4 * PX}" fill="rgb(255,236,190)" fill-opacity=".3" filter="url(#moonGlow)"/><circle cx="${mx}" cy="${my}" r="${mr}" fill="#ecd7a4"/><circle cx="${mx - 14 * PX}" cy="${my - 6 * PX}" r="${mr}" fill="#fff3cf" clip-path="url(#moonClip)"/></g>`;
  }
  if (art === "rays") {
    const cx = WIDTH / 2; const cy = HEIGHT * .24; const R = 4000;
    const profile = (t: number) => {
      const stops: Array<[number, number]> = [[0, 0], [.08, 0], [.10, .1], [.12, .1], [.14, 0], [.24, 0], [.26, .08], [.28, .08], [.30, 0], [1, 0]];
      for (let i = 1; i < stops.length; i += 1) if (t <= stops[i]![0]) { const [a, va] = stops[i - 1]!; const [b, vb] = stops[i]!; return b === a ? vb : va + (vb - va) * ((t - a) / (b - a)); }
      return 0;
    };
    const wedges: string[] = [];
    const step = .002;
    for (let t = .08; t < .30; t += step) {
      const alpha = profile(t + step / 2); if (alpha <= 0.002) continue;
      const a1 = ((200 + t * 360) * Math.PI) / 180; const a2 = ((200 + (t + step) * 360 + .15) * Math.PI) / 180;
      wedges.push(`<path d="M${cx} ${cy}L${cx + Math.sin(a1) * R} ${cy - Math.cos(a1) * R}L${cx + Math.sin(a2) * R} ${cy - Math.cos(a2) * R}Z" fill="rgb(221,189,131)" fill-opacity="${alpha}"/>`);
    }
    const top = HEIGHT * .15;
    return `${wedges.join("")}<g opacity=".75" fill="#ddbd83"><rect x="${cx - 1.5 * PX}" y="${top}" width="${3 * PX}" height="${54 * PX}" rx="${2 * PX}"/><rect x="${cx - 1.5 * PX - 14 * PX}" y="${top + 14 * PX}" width="${31 * PX}" height="${3 * PX}" rx="${2 * PX}"/></g>`;
  }
  const a = validColor(accent, "#d7b77d");
  if (art === "grain") return scene(`<defs><pattern id="gr" width="31" height="37" patternUnits="userSpaceOnUse"><circle cx="3" cy="7" r=".8" fill="#fff" opacity=".18"/><circle cx="18" cy="13" r=".65" fill="#fff" opacity=".15"/><circle cx="26" cy="31" r=".8" fill="#000" opacity=".12"/><circle cx="10" cy="28" r=".55" fill="#fff" opacity=".13"/></pattern></defs><rect x="-200" width="790" height="800" fill="url(#gr)"/>`);
  if (art === "geometry") return scene(`<defs><pattern id="geo" width="76" height="76" patternUnits="userSpaceOnUse" patternTransform="rotate(${(seed * 17) % 90})"><path d="M38 0L76 38 38 76 0 38Z" fill="none" stroke="${a}" stroke-opacity=".16" stroke-width="1.1"/><circle cx="38" cy="38" r="3" fill="${a}" opacity=".15"/></pattern></defs><rect x="-200" width="790" height="800" fill="url(#geo)"/>`);
  if (art === "bokeh") return scene(Array.from({ length: 19 }, (_, index) => { const x = (index * 83 + seed * 19) % 390; const y = (index * 137 + seed * 23) % 800; const radius = 7 + ((index * 11 + seed) % 20); return `<circle cx="${x}" cy="${y}" r="${radius}" fill="none" stroke="${a}" stroke-opacity="${.06 + (index % 4) * .025}" stroke-width="2"/>`; }).join(""));
  if (art === "cross") return scene(`<path d="M195 240v260m-86-173h172" stroke="${a}" stroke-width="16" stroke-linecap="round" opacity=".11" fill="none"/><path d="M195 255v230m-72-158h144" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".12" fill="none"/>`);
  if (art === "olive") return scene(`<g fill="none" stroke="${a}" stroke-opacity=".2" stroke-width="2"><path d="M-30 660Q110 570 190 405T420 110"/><path d="M35 625Q-4 568 20 530Q80 535 91 582Q70 616 35 625Z"/><path d="M87 570Q67 492 113 467Q174 490 154 541Q126 566 87 570Z"/><path d="M146 477Q132 398 180 378Q235 404 211 449Q181 477 146 477Z"/><path d="M218 373Q215 300 263 282Q310 316 282 353Q253 379 218 373Z"/><path d="M292 260Q307 193 355 190Q391 234 357 260Q325 276 292 260Z"/></g>`);
  return "";
}
function fontFamily(value?: string): string {
  if (value === "Manrope" || value === "Arial") return "Manrope, sans-serif";
  return "Lora, serif";
}

export function buildIjamboSvg(post: SharePost): string {
  const background = resolveIjamboBackground(post.backgroundId);
  const gradient = gradientSvg(background.definition.background);
  const fallback = background.textTone === "light" ? "#3c1830" : "#f5ecdf";
  const accent = validColor(background.definition.accent || fallback, fallback);
  const textColor = background.textTone === "light" ? "#fffaf2" : "#382d2a";
  const customLayers = Array.isArray(post.layers) ? post.layers.slice(0, 24) : [];
  const layers = customLayers.length ? customLayers.map((layer) => {
    const x = Math.max(0, Math.min(100, Number(layer.x ?? 50))) * WIDTH / 100;
    const y = Math.max(0, Math.min(100, Number(layer.y ?? 50))) * HEIGHT / 100;
    const fill = validColor(layer.style?.color || textColor, textColor);
    const rotation = Math.max(-180, Math.min(180, Number(layer.rotation || 0)));
    if (layer.type === "circle" || layer.type === "rectangle" || layer.type === "square") {
      const width = Math.max(4, Math.min(90, Number(layer.shapeWidth ?? (layer.type === "rectangle" ? 46 : 22)))) * WIDTH / 100;
      const height = layer.type === "square" || layer.type === "circle" ? width : Math.max(2, Math.min(90, Number(layer.shapeHeight ?? 15))) * HEIGHT / 100;
      const opacity = Math.max(0, Math.min(1, Number(layer.shapeOpacity ?? .24)));
      const transform = rotation ? ` transform="rotate(${rotation} ${x} ${y})"` : "";
      if (layer.type === "circle") return `<ellipse cx="${x}" cy="${y}" rx="${width / 2}" ry="${height / 2}" fill="${fill}" fill-opacity="${opacity}" stroke="${fill}" stroke-opacity=".88" stroke-width="3"${transform}/>`;
      return `<rect x="${x - width / 2}" y="${y - height / 2}" width="${width}" height="${height}" rx="${layer.type === "square" ? 18 : 22}" fill="${fill}" fill-opacity="${opacity}" stroke="${fill}" stroke-opacity=".88" stroke-width="3"${transform}/>`;
    }
    const size = Math.max(22, Math.min(160, Number(layer.style?.fontSize ?? 7) * WIDTH / 100 * Number(layer.scale ?? 1)));
    const anchor = layer.style?.align === "left" ? "start" : layer.style?.align === "right" ? "end" : "middle";
    const boxWidth = WIDTH * .82;
    const textX = anchor === "start" ? x - boxWidth / 2 : anchor === "end" ? x + boxWidth / 2 : x;
    const serif = fontFamily(layer.style?.fontFamily).startsWith("Lora");
    const lines = wrapByWidth(layer.text || "", size, boxWidth * 1.07, serif ? .5 : .56);
    const firstY = y - ((lines.length - 1) * size * 1.18) / 2 + size * .34;
    const tspans = lines.map((line, index) => `<tspan x="${textX}" dy="${index ? size * 1.18 : 0}">${xml(line)}</tspan>`).join("");
    return `<text x="${textX}" y="${firstY}" fill="${fill}" font-family="${fontFamily(layer.style?.fontFamily)}" font-size="${size}" font-weight="${xml(layer.style?.weight || "700")}" text-anchor="${anchor}" transform="rotate(${rotation} ${x} ${y})">${tspans}</text>`;
  }).join("") : (() => {
    const lines = wrapWords(post.text || "", 30);
    const size = lines.length > 4 ? 54 : lines.length > 2 ? 64 : 78;
    const top = 900 - (lines.length - 1) * size * .55;
    const text = lines.map((line, index) => `<tspan x="540" dy="${index ? size * 1.14 : 0}">${xml(line)}</tspan>`).join("");
    return `<text x="540" y="${top}" text-anchor="middle" fill="${textColor}" font-family="Lora, serif" font-size="${size}" font-weight="700" paint-order="stroke" stroke="#000" stroke-opacity=".12" stroke-width="2">${text}</text>`;
  })();
  const hasReferenceLayer = customLayers.some((layer) => layer.source === "reference");
  const hasCaptionLayer = customLayers.some((layer) => layer.source === "caption");
  const reference = post.reference && !hasReferenceLayer ? `<text x="540" y="1380" text-anchor="middle" fill="${accent}" font-family="Manrope, sans-serif" font-size="30" font-weight="700" letter-spacing="3">${xml(post.reference)}</text>` : "";
  const captionLines = wrapWords(hasCaptionLayer ? "" : (post.caption || "MEET ENIHAKOLE"), 54).slice(0, 2);
  const caption = captionLines.map((line, index) => `<tspan x="540" dy="${index ? 34 : 0}">${xml(line)}</tspan>`).join("");
  const safeGradientPaints = [...gradient.paints].reverse().join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${CANVAS_HEIGHT}" viewBox="0 0 ${WIDTH} ${CANVAS_HEIGHT}"><defs>${gradient.defs.join("")}</defs><rect width="${WIDTH}" height="${CANVAS_HEIGHT}" fill="${fallback}"/><g transform="translate(${CARD_OFFSET_X} 0) scale(${CARD_SCALE})">${safeGradientPaints}${cardArt(background.definition.art, accent, background.id)}${layers}${reference}<text x="540" y="1700" text-anchor="middle" fill="${textColor}" fill-opacity=".86" font-family="Manrope, sans-serif" font-size="26">${caption}</text><text x="540" y="1830" text-anchor="middle" fill="${textColor}" fill-opacity=".68" font-family="Manrope, sans-serif" font-size="20" letter-spacing="5">MEET ENIHAKOLE</text></g></svg>`;
}

// Serverless hosts ship almost no fonts, so the card fonts travel with the function (see vercel.json includeFiles).
function fontFiles(): string[] {
  const names = ["Manrope_400Regular", "Manrope_600SemiBold", "Manrope_700Bold", "Manrope_800ExtraBold", "Lora_600SemiBold", "Lora_700Bold"].map((name) => `${name}.ttf`);
  const roots = [join(process.cwd(), "server", "fonts"), join(process.cwd(), "frontend", "server", "fonts")];
  try { roots.push(join(fileURLToPath(new URL(".", import.meta.url)), "fonts")); } catch { /* import.meta.url unavailable */ }
  const root = roots.find((dir) => existsSync(join(dir, names[0]!)));
  return root ? names.map((name) => join(root, name)).filter((file) => existsSync(file)) : [];
}
let cachedFonts: string[] | null = null;

export function renderIjamboPng(post: SharePost): Buffer {
  const svg = buildIjamboSvg(post);
  cachedFonts ||= fontFiles();
  return new Resvg(svg, { fitTo: { mode: "width", value: IJAMBO_OG_IMAGE_WIDTH }, font: { fontFiles: cachedFonts, loadSystemFonts: cachedFonts.length === 0, defaultFontFamily: "Manrope" } }).render().asPng();
}

