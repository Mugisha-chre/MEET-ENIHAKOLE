import { Resvg } from "@resvg/resvg-js";
import { resolveIjamboBackground } from "../shared/ijamboBackgrounds.js";

type TextLayer = {
  id?: string; type?: "text" | "circle" | "rectangle" | "square"; source?: "reference" | "caption" | "tags";
  text?: string; x?: number; y?: number; scale?: number; rotation?: number;
  shapeWidth?: number; shapeHeight?: number; shapeOpacity?: number;
  style?: { fontFamily?: string; fontSize?: number; color?: string; align?: string; weight?: string };
};
type SharePost = {
  id: string; text?: string; reference?: string; caption?: string; backgroundId?: string;
  layers?: TextLayer[]; creatorName?: string; updatedAt?: string | Date;
  audio?: { title?: string; artist?: string };
};

const WIDTH = 1080;
const HEIGHT = 1350;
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
function colorStop(raw: string): { color: string; opacity: number; offset?: number } | null {
  const token = raw.trim();
  const colorMatch = token.match(/(#[\da-f]{3,8}|transparent|white|black)/i);
  if (!colorMatch) return null;
  const rawColor = colorMatch[1]!.toLowerCase();
  let color = rawColor; let opacity = 1;
  if (rawColor === "transparent") { color = "#000000"; opacity = 0; }
  else if (rawColor === "white") color = "#ffffff";
  else if (rawColor === "black") color = "#000000";
  else if (rawColor.length === 4) color = `#${rawColor[1]}${rawColor[1]}${rawColor[2]}${rawColor[2]}${rawColor[3]}${rawColor[3]}`;
  else if (rawColor.length === 5) { color = `#${rawColor[1]}${rawColor[1]}${rawColor[2]}${rawColor[2]}${rawColor[3]}${rawColor[3]}`; opacity = parseInt(rawColor[4]! + rawColor[4]!, 16) / 255; }
  else if (rawColor.length === 9) { opacity = parseInt(rawColor.slice(7, 9), 16) / 255; color = rawColor.slice(0, 7); }
  else if (rawColor.length === 7) color = rawColor;
  else return null;
  const offsetMatch = token.match(/(-?\d+(?:\.\d+)?)%\s*$/);
  return { color, opacity, ...(offsetMatch ? { offset: Math.max(0, Math.min(100, Number(offsetMatch[1]))) } : {}) };
}
function gradientSvg(value: string): { defs: string[]; paints: string[] } {
  const defs: string[] = []; const paints: string[] = [];
  splitCssLayers(value).forEach((layer, index) => {
    const match = layer.match(/^(radial-gradient|linear-gradient|repeating-linear-gradient)\((.*)\)$/i);
    if (!match) return;
    const kind = match[1]!.toLowerCase(); const args = splitGradientArgs(match[2]!);
    let direction = "";
    if (kind === "linear-gradient" || kind === "repeating-linear-gradient") {
      if (/^(?:-?\d+(?:\.\d+)?deg|to\s+)/i.test(args[0] || "")) direction = args.shift() || "";
    }
    let radialPosition = "50% 50%";
    if (kind === "radial-gradient" && /\bat\b/i.test(args[0] || "")) {
      const first = args.shift() || "";
      const position = first.match(/at\s+([\d.]+%|left|center|right)\s+([\d.]+%|top|center|bottom)/i);
      if (position) {
        const x = position[1]!.includes("%") ? position[1]! : ({ left: "0%", center: "50%", right: "100%" } as Record<string, string>)[position[1]!.toLowerCase()] || "50%";
        const y = position[2]!.includes("%") ? position[2]! : ({ top: "0%", center: "50%", bottom: "100%" } as Record<string, string>)[position[2]!.toLowerCase()] || "50%";
        radialPosition = `${x} ${y}`;
      }
    } else if (kind === "radial-gradient" && /^(?:circle|ellipse)\b/i.test(args[0] || "")) args.shift();
    const stops = args.map(colorStop).filter((item): item is NonNullable<typeof item> => Boolean(item));
    if (!stops.length) return;
    const normalized = stops.map((stop, i) => ({ ...stop, offset: stop.offset ?? (stops.length < 2 ? 0 : (i / (stops.length - 1)) * 100) }));
    const id = `g${index}`;
    const stopTags = normalized.map((stop) => `<stop offset="${stop.offset}%" stop-color="${stop.color}" stop-opacity="${stop.opacity}"/>`).join("");
    if (kind === "radial-gradient") {
      const [cx, cy] = radialPosition.split(" ");
      defs.push(`<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="78%">${stopTags}</radialGradient>`);
      paints.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#${id})"/>`);
    } else if (kind === "repeating-linear-gradient") {
      const angle = Number(direction.match(/-?\d+(?:\.\d+)?/)?.[0] || 45);
      const color = normalized[1]?.color || normalized[0]!.color;
      const opacity = normalized[1]?.opacity ?? normalized[0]!.opacity;
      const spacing = Math.max(12, Math.min(44, (normalized[1]?.offset || 20) || 20));
      defs.push(`<pattern id="${id}" width="${spacing}" height="${spacing}" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})"><path d="M0 0V${spacing}" stroke="${color}" stroke-opacity="${opacity * .3}" stroke-width="1.3"/></pattern>`);
      paints.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#${id})"/>`);
    } else {
      const deg = Number(direction.match(/-?\d+(?:\.\d+)?/)?.[0] || 180);
      const radians = (deg - 90) * Math.PI / 180;
      const dx = Math.cos(radians) * .5; const dy = Math.sin(radians) * .5;
      const to = direction.toLowerCase().match(/to\s+(top|bottom|left|right)/)?.[1];
      const vector = to === "top" ? [0, -1] : to === "bottom" ? [0, 1] : to === "left" ? [-1, 0] : to === "right" ? [1, 0] : [dx, dy];
      defs.push(`<linearGradient id="${id}" x1="${50 - vector[0]! * 50}%" y1="${50 - vector[1]! * 50}%" x2="${50 + vector[0]! * 50}%" y2="${50 + vector[1]! * 50}%">${stopTags}</linearGradient>`);
      paints.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#${id})"/>`);
    }
  });
  return { defs, paints };
}
function cardArt(art?: string, accent = "#d7b77d"): string {
  const color = validColor(accent, "#d7b77d");
  if (art === "glow") return `<g fill="none" stroke="${color}" stroke-opacity=".14" stroke-width="2"><circle cx="190" cy="220" r="225"/><circle cx="190" cy="220" r="185"/><circle cx="190" cy="220" r="145"/></g>`;
  if (art === "frame") return `<rect x="48" y="48" width="984" height="1254" rx="26" fill="none" stroke="${color}" stroke-opacity=".55" stroke-width="2"/><path d="M540 105v74m-28-37h56m-28 37v38" stroke="${color}" stroke-width="3" stroke-linecap="round" opacity=".5"/>`;
  if (art === "sunrise") return `<circle cx="805" cy="565" r="84" fill="#ffe8b6" opacity=".62"/><path d="M0 960Q210 780 430 960T850 930T1080 900V1350H0Z" fill="#4b354f" opacity=".52"/><path d="M0 1080Q260 950 560 1080T1080 1040V1350H0Z" fill="#322b4c" opacity=".68"/>`;
  if (art === "stars") return `<circle cx="850" cy="190" r="76" fill="#fff4d6" opacity=".82"/><circle cx="878" cy="166" r="76" fill="#1b1637" opacity=".96"/>${Array.from({ length: 48 }, (_, i) => `<circle cx="${(i * 137 + 41) % 1040 + 20}" cy="${(i * 83 + 35) % 670 + 24}" r="${i % 4 === 0 ? 2.6 : 1.3}" fill="#fff3d2" opacity=".${i % 5 + 4}"/>`).join("")}`;
  if (art === "rays") return `<g stroke="${color}" stroke-opacity=".18" stroke-width="4">${Array.from({ length: 23 }, (_, i) => `<path d="M540 400L${-320 + i * 105} 0"/>`).join("")}</g><path d="M540 280v178m-58-98h116" stroke="#ead7aa" stroke-width="14" stroke-linecap="round" opacity=".75"/>`;
  if (art === "geometry") return `<g fill="none" stroke="${color}" stroke-opacity=".2" stroke-width="2"><circle cx="180" cy="260" r="120"/><circle cx="180" cy="260" r="76"/><path d="M760 100L1030 430H690Z M80 1050L360 760L510 1160Z"/></g>`;
  if (art === "bokeh") return Array.from({ length: 24 }, (_, i) => `<circle cx="${(i * 173 + 53) % 1080}" cy="${(i * 227 + 121) % 1350}" r="${18 + (i % 5) * 9}" fill="${color}" opacity=".${i % 3 + 1}"/>`).join("");
  if (art === "cross") return `<path d="M540 210v280m-92-188h184" stroke="${color}" stroke-opacity=".24" stroke-width="18" stroke-linecap="round"/>`;
  if (art === "olive") return `<g fill="none" stroke="${color}" stroke-opacity=".3" stroke-width="4"><path d="M-20 1160Q220 920 360 760Q430 660 480 520"/><path d="M180 990q-10-110-115-120q-5 105 115 120Zm100-125q25-125 135-135q-5 115-135 135Zm80-105q-15-110-115-145q-12 105 115 145Z"/></g>`;
  if (art === "grain") return Array.from({ length: 260 }, (_, i) => `<circle cx="${(i * 73 + 19) % 1080}" cy="${(i * 131 + 31) % 1350}" r=".8" fill="#fff" opacity=".09"/>`).join("");
  return "";
}
function fontFamily(value?: string): string {
  if (value === "Manrope" || value === "Arial") return "Arial,sans-serif";
  return "Georgia,serif";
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
    const lines = wrapWords(layer.text || "", 30);
    const tspans = lines.map((line, index) => `<tspan x="${x}" dy="${index ? size * 1.16 : 0}">${xml(line)}</tspan>`).join("");
    return `<text x="${x}" y="${y}" fill="${fill}" font-family="${fontFamily(layer.style?.fontFamily)}" font-size="${size}" font-weight="${xml(layer.style?.weight || "700")}" text-anchor="${anchor}" transform="rotate(${rotation} ${x} ${y})">${tspans}</text>`;
  }).join("") : (() => {
    const lines = wrapWords(post.text || "", 30);
    const size = lines.length > 4 ? 54 : lines.length > 2 ? 64 : 78;
    const top = 630 - (lines.length - 1) * size * .55;
    const text = lines.map((line, index) => `<tspan x="540" dy="${index ? size * 1.14 : 0}">${xml(line)}</tspan>`).join("");
    return `<text x="540" y="${top}" text-anchor="middle" fill="${textColor}" font-family="Georgia,serif" font-size="${size}" font-weight="700" paint-order="stroke" stroke="#000" stroke-opacity=".12" stroke-width="2">${text}</text>`;
  })();
  const hasReferenceLayer = customLayers.some((layer) => layer.source === "reference");
  const hasCaptionLayer = customLayers.some((layer) => layer.source === "caption");
  const reference = post.reference && !hasReferenceLayer ? `<text x="540" y="1026" text-anchor="middle" fill="${accent}" font-family="Arial,sans-serif" font-size="26" font-weight="700" letter-spacing="3">${xml(post.reference)}</text>` : "";
  const captionLines = wrapWords(hasCaptionLayer ? "" : (post.caption || "MEET ENIHAKOLE"), 64).slice(0, 2);
  const caption = captionLines.map((line, index) => `<tspan x="540" dy="${index ? 28 : 0}">${xml(line)}</tspan>`).join("");
  const safeGradientPaints = [...gradient.paints].reverse().join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs>${gradient.defs.join("")}<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity=".04"/><stop offset="1" stop-color="#000" stop-opacity=".12"/></linearGradient></defs><rect width="${WIDTH}" height="${HEIGHT}" fill="${fallback}"/>${safeGradientPaints}<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#shade)"/>${cardArt(background.definition.art, accent)}<rect x="34" y="34" width="1012" height="1282" rx="26" fill="none" stroke="${accent}" stroke-opacity=".24" stroke-width="1.5"/>${layers}${reference}<text x="540" y="1195" text-anchor="middle" fill="${textColor}" fill-opacity=".86" font-family="Arial,sans-serif" font-size="19">${caption}</text><text x="540" y="1290" text-anchor="middle" fill="${textColor}" fill-opacity=".68" font-family="Arial,sans-serif" font-size="15" letter-spacing="4">MEET ENIHAKOLE</text></svg>`;
}

export function renderIjamboPng(post: SharePost): Buffer {
  const svg = buildIjamboSvg(post);
  return new Resvg(svg, { fitTo: { mode: "width", value: WIDTH }, font: { loadSystemFonts: true, defaultFontFamily: "Arial" } }).render().asPng();
}

export async function fetchIjamboSharePost(id: string, _requestHost?: string): Promise<{ post: SharePost; appUrl: string } | null> {
  const configuredApiUrl = (process.env.BACKEND_API_URL || process.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
  if (!configuredApiUrl) throw new Error("Set BACKEND_API_URL on the Vercel project to the Render API base URL.");
  const apiUrl = configuredApiUrl.endsWith("/api") ? configuredApiUrl : `${configuredApiUrl}/api`;
  const response = await fetch(`${apiUrl}/ijambo/${encodeURIComponent(id)}/share-data`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4500) });
  if (!response.ok) return null;
  const data = await response.json() as { post?: SharePost };
  if (!data.post) return null;
  const configuredSiteUrl = (process.env.PUBLIC_SITE_URL || process.env.FRONTEND_APP_URL || "").trim().replace(/\/+$/, "");
  const siteUrl = /^https:\/\//i.test(configuredSiteUrl) ? configuredSiteUrl : "";
  const vercelHost = (process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "meet-enihakole.vercel.app").replace(/^https?:\/\//, "").split("/")[0];
  const appUrl = siteUrl || `https://${vercelHost}`;
  return { post: data.post, appUrl };
}
