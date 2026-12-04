import type { IjamboPost } from "./ijamboPosts";

export type IjamboLayer = NonNullable<IjamboPost["layers"]>[number];
export type IjamboAudioTrack = {
  id: string;
  title: string;
  artist: string;
  tags: string[];
  genre?: string;
  moods?: string[];
  suggestedStart?: number;
  isFeatured?: boolean;
  isStarred?: boolean;
  coverUrl?: string;
  audioUrl: string;
  duration: number;
  waveform?: number[];
  usageCount?: number;
};
export type IjamboEditorDraft = {
  backgroundId: string;
  layers: IjamboLayer[];
  text: string;
  reference: string;
  caption: string;
  tags: string[];
  audio: IjamboAudioTrack | null;
  audioStart: number;
  audioEnd: number;
  audioDisplay: "none" | "chip" | "sticker";
  // Centre of the music chip as a percentage of the card; null/undefined keeps the default bottom-left spot.
  audioChipX?: number | null;
  audioChipY?: number | null;
  audioChipScale?: number | null;
  audioChipRotation?: number | null;
};
