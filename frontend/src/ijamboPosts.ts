// Ijambo — Word of God posts. Every post is published by Enihakole (no per-post account is shown).
// To add a post, copy one entry: pick a `theme`, a `mood` (0-3 changes the background sound), and fill in the verse, reference and description.
export type IjamboTheme = "burgundy" | "cream" | "sunrise" | "midnight" | "royal";

export interface IjamboPost {
  id: string;
  theme: IjamboTheme;
  mood: 0 | 1 | 2 | 3;
  text: string;
  reference: string;
  caption: string;
  tags: string[];
  likes: number;
}

export const IJAMBO_POSTS: IjamboPost[] = [
  { id: "zaburi-23-1", theme: "burgundy", mood: 0, text: "Uhoraho ni we mushumba wanjye, sinzakena.", reference: "ZABURI 23:1", caption: "Even in the valley, He walks with you. Rest in that today.", tags: ["Amahoro", "Zaburi"], likes: 2400 },
  { id: "zaburi-119-105", theme: "cream", mood: 1, text: "Ijambo ryawe ni itara ry’ibirenge byanjye.", reference: "ZABURI 119:105", caption: "A lamp does not shout. It simply shows the next step.", tags: ["Umucyo", "Ijambo"], likes: 1100 },
  { id: "yohani-8-12", theme: "sunrise", mood: 2, text: "Ndi umucyo w’isi; unkurikira ntazagenda mu mwijima.", reference: "YOHANI 8:12", caption: "Begin the day facing the light.", tags: ["Igitondo", "Umucyo"], likes: 3900 },
  { id: "zaburi-27-14", theme: "royal", mood: 3, text: "Wiringire Uhoraho, ukomere ubutwari.", reference: "ZABURI 27:14", caption: "Waiting is not wasted when you wait on Him.", tags: ["Kwizera", "Ubutwari"], likes: 860 },
  { id: "matayo-11-28", theme: "midnight", mood: 1, text: "Mwebwe mwese abaruha n’abahetamye munsange, nzabaruhura.", reference: "MATAYO 11:28", caption: "Lay it down tonight. He is already carrying it.", tags: ["Ikiruhuko", "Ijoro"], likes: 1750 },
  { id: "isaya-41-10", theme: "burgundy", mood: 2, text: "Witinya, kuko ndi kumwe nawe.", reference: "ISAYA 41:10", caption: "Fear is loud, but His promise is louder.", tags: ["Humura", "Isezerano"], likes: 1320 },
];
