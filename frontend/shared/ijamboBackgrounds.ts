export type IjamboTextTone = "light" | "dark";
export type IjamboBackgroundCategory =
  | "Existing"
  | "Burgundy & Gold"
  | "Dark & Elegant"
  | "Soft Light"
  | "Sunrise & Sunset"
  | "Nature & Olive"
  | "Ocean & Sky"
  | "Pastel"
  | "Bold & Vibrant"
  | "Minimal"
  | "Texture/Pattern";

export interface IjamboBackground {
  id: string;
  name: string;
  category: IjamboBackgroundCategory;
  type: "legacy" | "gradient" | "pattern";
  definition: { background: string; art?: "glow" | "frame" | "sunrise" | "stars" | "rays" | "grain" | "geometry" | "bokeh" | "cross" | "olive"; accent?: string };
  textTone: IjamboTextTone;
  isLegacy: boolean;
}

// The five legacy definitions deliberately mirror the original Ijambo CSS backgrounds.
// Legacy decorative artwork (glow/frame/sunrise/stars/rays) remains in IjamboPage's original SVG/CSS layers.
const LEGACY_BACKGROUNDS: IjamboBackground[] = [
  { id: "legacy-01", name: "Burgundy Glow", category: "Existing", type: "legacy", definition: { background: "radial-gradient(circle at 20% 15%, #b3355d 0, transparent 45%), radial-gradient(circle at 90% 80%, #4a1e2c 0, transparent 55%), linear-gradient(160deg, #7d1c38, #2a0f1b 80%)", art: "glow", accent: "#ddbd83" }, textTone: "light", isLegacy: true },
  { id: "legacy-02", name: "Warm Scripture", category: "Existing", type: "legacy", definition: { background: "radial-gradient(circle at 80% 10%, #fff 0, transparent 50%), linear-gradient(170deg, #f6ede2, #ecd9bd)", art: "frame", accent: "#a77935" }, textTone: "dark", isLegacy: true },
  { id: "legacy-03", name: "Sunrise Valley", category: "Existing", type: "legacy", definition: { background: "linear-gradient(180deg, #2b2a55 0, #a2406a 34%, #f0a36a 55%, #fbd89b 62%, #e9a25e 63%)", art: "sunrise", accent: "#fff3cf" }, textTone: "light", isLegacy: true },
  { id: "legacy-04", name: "Midnight Stars", category: "Existing", type: "legacy", definition: { background: "radial-gradient(ellipse at 70% 12%, #2d2a6e 0, transparent 55%), linear-gradient(180deg, #0c0a24, #1d1033 55%, #2a0f1b)", art: "stars", accent: "#fff3cf" }, textTone: "light", isLegacy: true },
  { id: "legacy-05", name: "Royal Rays", category: "Existing", type: "legacy", definition: { background: "radial-gradient(circle at 50% 28%, #25368f 0, transparent 60%), linear-gradient(170deg, #0f1b5a, #3a1230 80%, #1a0b14)", art: "rays", accent: "#ddbd83" }, textTone: "light", isLegacy: true },
];

type Palette = { category: Exclude<IjamboBackgroundCategory, "Existing">; tone: IjamboTextTone; colors: [string, string, string][]; pattern?: boolean };
const PALETTES: Palette[] = [
  { category: "Burgundy & Gold", tone: "light", colors: [["#551b33", "#8c3150", "#d7ad68"], ["#35101f", "#762744", "#c99b57"], ["#6b203e", "#321323", "#e0bd7d"], ["#4b172d", "#a13f59", "#e6c58e"], ["#782849", "#401526", "#b98a48"], ["#381322", "#8c284c", "#f0d49c"], ["#5a1b36", "#9f4660", "#d4a85f"], ["#2e1020", "#6d2643", "#c49b68"], ["#70213d", "#3a1228", "#e7c88f"], ["#4e1930", "#873653", "#d6b77c"]] },
  { category: "Dark & Elegant", tone: "light", colors: [["#101426", "#272d50", "#8b6b85"], ["#171522", "#3c2638", "#b28d73"], ["#101c2c", "#24445a", "#b89c72"], ["#191226", "#4d2340", "#926c83"], ["#0b1722", "#263a48", "#728d91"], ["#1a1727", "#49344e", "#c2a27c"], ["#111625", "#343c62", "#b08b61"], ["#21131b", "#542a36", "#c89b74"], ["#0e1c26", "#2e3d49", "#9a8d72"], ["#171322", "#34334d", "#d2b582"]] },
  { category: "Soft Light", tone: "dark", colors: [["#fff8ef", "#f4e4d1", "#d9b887"], ["#f7f0e7", "#e8d9c9", "#c39c73"], ["#fffdf6", "#e9e5d7", "#c8b58a"], ["#f8eadf", "#efd7c8", "#c99c83"], ["#f8f3e8", "#e5e0d0", "#aaa67d"], ["#fff9f1", "#eedfc9", "#bd9b70"], ["#f3eee5", "#ddd6c8", "#b89e84"], ["#fffaf0", "#f0e4d6", "#d3b28d"], ["#f6eee6", "#e9dbcf", "#b39b89"], ["#fbf6ed", "#e8e2d5", "#c5ad87"]] },
  { category: "Sunrise & Sunset", tone: "dark", colors: [["#f7c47d", "#dc806e", "#71415f"], ["#f6d49a", "#e98d78", "#5e3e67"], ["#ffd4a1", "#c86a72", "#382f5a"], ["#f5b87f", "#e08067", "#6d405b"], ["#ffe0ae", "#ed9b71", "#88516a"], ["#f8c18d", "#cb6b7a", "#43365f"], ["#ffdda1", "#e68b68", "#4e3d65"], ["#f4b77c", "#bd6572", "#3f3158"], ["#ffe0b2", "#e99a86", "#6a3f64"], ["#f4c88c", "#d67c76", "#463456"]] },
  { category: "Nature & Olive", tone: "light", colors: [["#1c352b", "#496343", "#c0a66a"], ["#263b2d", "#65704b", "#d0b77c"], ["#183c37", "#53705d", "#b9aa75"], ["#34422b", "#7b784d", "#ddc48c"], ["#1b332e", "#4f6548", "#9e9b68"], ["#26372a", "#6b7351", "#c7a875"], ["#16352d", "#3d6a5b", "#c8bc8c"], ["#303d2b", "#69764d", "#d5bb82"], ["#1a3830", "#58684a", "#a68b5b"], ["#27372b", "#5a7150", "#d7c08b"]] },
  { category: "Ocean & Sky", tone: "light", colors: [["#102c4b", "#286080", "#a3c5cf"], ["#153550", "#397c91", "#d2c6a0"], ["#1b3d63", "#4e83a1", "#b6cbd2"], ["#112f42", "#286a78", "#d1b98f"], ["#1a345d", "#52789b", "#d1d8db"], ["#103a52", "#34859a", "#b2c8bd"], ["#1a2f53", "#526e9a", "#d3bd9c"], ["#133448", "#3b7185", "#a6c4ca"], ["#202f55", "#55779b", "#c4c9d2"], ["#12374a", "#3b7b88", "#d6c29a"]] },
  { category: "Pastel", tone: "dark", colors: [["#f3d8dc", "#d9c9e9", "#a6b8dc"], ["#f8dfcc", "#e9c6cf", "#bba9d9"], ["#d9e8df", "#c4d8e7", "#e9d9bc"], ["#f1d9bc", "#e7c5da", "#bbc9e6"], ["#f7dfd8", "#d7d1e9", "#b5d8d1"], ["#e5e1f2", "#d7c4e3", "#f2d5c4"], ["#e3eee3", "#c5d9d1", "#e6d3b5"], ["#f4e0e4", "#d6d8ee", "#bfd8e3"], ["#f8e8d5", "#e5d4e2", "#cbd8e9"], ["#e1e9f3", "#d9d5e8", "#f3ddc9"]] },
  { category: "Bold & Vibrant", tone: "light", colors: [["#31134b", "#8b2864", "#ed9a4e"], ["#102c62", "#9b315d", "#f1bd4e"], ["#1c3153", "#087d83", "#e3a34f"], ["#4d1747", "#b52b62", "#f09a62"], ["#102d49", "#3157a1", "#d58e55"], ["#3e1741", "#8c3d7d", "#e2bd53"], ["#172d4b", "#1d8278", "#d6a24d"], ["#4c193c", "#ab3d4c", "#e8a04f"], ["#1c2554", "#5b4eaa", "#e2a654"], ["#2f1748", "#9c3b70", "#edc15f"]] },
  { category: "Minimal", tone: "dark", colors: [["#f4f0e8", "#e7dfd1", "#c4b8a3"], ["#f7f4ee", "#e7e4dc", "#b6b8ae"], ["#eeeae1", "#d9d5ca", "#a9a392"], ["#f7f1e9", "#e9e0d6", "#c3aa9b"], ["#f2f0e9", "#deded5", "#aaaE9f"], ["#f8f5ee", "#e8e4da", "#c9c1ad"], ["#efeee8", "#d9ddd5", "#b1baae"], ["#f8f2e8", "#e8ddd0", "#c1aa96"], ["#f3efe8", "#e1ddd3", "#a9a99b"], ["#f6f3ed", "#e4e1d8", "#b8b1a3"]] },
  { category: "Texture/Pattern", tone: "light", pattern: true, colors: [["#321421", "#6c2841", "#c29a63"], ["#12273a", "#31536b", "#d2b77e"], ["#27372b", "#58684b", "#c7b47e"], ["#4b172d", "#873553", "#d7b17a"], ["#1d243a", "#454c67", "#b7a58a"], ["#263b45", "#456c6d", "#d7c28f"], ["#3a1c30", "#784258", "#cda56e"], ["#122b2f", "#3a6861", "#c0b07e"], ["#242138", "#53465e", "#c5a67c"], ["#3a2520", "#775443", "#d5bd90"]] },
];

function createBackgrounds(): IjamboBackground[] {
  const backgrounds: IjamboBackground[] = [];
  let sequence = 1;
  for (const palette of PALETTES) {
    palette.colors.forEach(([base, mid, accent], index) => {
      const angle = (index * 17 + sequence * 7) % 360;
      const x = 14 + ((index * 13 + sequence * 3) % 74);
      const y = 12 + ((index * 19 + sequence * 5) % 70);
      const glow = `radial-gradient(ellipse at ${x}% ${y}%, ${accent}44 0%, transparent ${42 + index % 4 * 5}%)`;
      const wash = `radial-gradient(circle at ${100 - x}% ${100 - y}%, ${mid}bb 0%, transparent 62%)`;
      const linear = `linear-gradient(${angle}deg, ${base} 0%, ${mid} 58%, ${base} 100%)`;
      const artCycle = ["geometry", "grain", "bokeh", "olive"] as const;
      const art = palette.category === "Texture/Pattern"
        ? artCycle[index % artCycle.length]
        : palette.category === "Burgundy & Gold" && index === 9
          ? "cross"
          : palette.category === "Nature & Olive" && index % 3 === 0
          ? "olive"
          : palette.category === "Sunrise & Sunset" && index % 3 === 0
            ? "rays"
            : palette.category === "Ocean & Sky" && index % 3 === 1
              ? "bokeh"
              : palette.category === "Bold & Vibrant" && index % 3 === 2
                ? "geometry"
                : undefined;
      const pattern = palette.pattern && index % 2 === 0
        ? `, repeating-linear-gradient(${angle + 45}deg, transparent 0 17px, ${accent}13 18px 19px)`
        : index % 3 === 1
          ? `, radial-gradient(circle at 18% 82%, ${accent}20 0 1px, transparent 2px)`
          : "";
      backgrounds.push({
        id: `bg-${String(sequence).padStart(3, "0")}`,
        name: `${palette.category} ${String(index + 1).padStart(2, "0")}`,
        category: palette.category,
        type: palette.pattern || art ? "pattern" : "gradient",
        definition: { background: `${glow}, ${wash}, ${linear}${pattern}`, accent, art },
        textTone: palette.tone,
        isLegacy: false,
      });
      sequence += 1;
    });
  }
  return backgrounds;
}

export const IJAMBO_BACKGROUNDS: IjamboBackground[] = [...LEGACY_BACKGROUNDS, ...createBackgrounds()];
export const IJAMBO_BACKGROUND_BY_ID = new Map(IJAMBO_BACKGROUNDS.map((item) => [item.id, item]));
export const DEFAULT_IJAMBO_BACKGROUND_ID = "legacy-01";
export const LEGACY_BACKGROUND_BY_THEME: Record<string, string> = {
  burgundy: "legacy-01", cream: "legacy-02", sunrise: "legacy-03", midnight: "legacy-04", royal: "legacy-05",
};
export function resolveIjamboBackground(id?: string | null): IjamboBackground {
  return IJAMBO_BACKGROUND_BY_ID.get(String(id || "")) || IJAMBO_BACKGROUND_BY_ID.get(DEFAULT_IJAMBO_BACKGROUND_ID)!;
}
