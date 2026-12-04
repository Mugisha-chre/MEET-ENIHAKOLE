/** Shared Ijambo domain types. Feed content is exclusively loaded from the database. */
export type IjamboTheme = "burgundy" | "cream" | "sunrise" | "midnight" | "royal" | "custom";
export interface IjamboPost {
  id: string; theme: IjamboTheme; text: string; reference: string; caption: string; tags: string[]; likes: number;
  backgroundId?: string; likedByMe?: boolean; creatorId?: string; creatorName?: string; publishedAt?: string; updatedAt?: string;
  layers?: Array<{ id: string; type?: "text" | "circle" | "rectangle" | "square"; source?: "reference" | "caption" | "tags"; text: string; x: number; y: number; scale: number; rotation: number; shapeWidth?: number; shapeHeight?: number; shapeOpacity?: number; style: { fontFamily: "Lora" | "Manrope" | "Arial" | "Georgia"; fontSize: number; color: string; align: "left" | "center" | "right"; weight: string } }>;
  audio?: { id: string; title: string; artist: string; tags?: string[]; coverUrl?: string; audioUrl: string; duration: number; waveform?: number[]; genre?: string; moods?: string[]; suggestedStart?: number } | null;
  audioId?: string | null; audioStart?: number; audioEnd?: number; audioDisplay?: "none" | "chip" | "sticker"; audioChipX?: number | null; audioChipY?: number | null; audioChipScale?: number | null; audioChipRotation?: number | null;
}
