import mongoose, { type InferSchemaType } from "mongoose";

const ijamboAudioSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  artist: { type: String, trim: true, maxlength: 120, default: "" },
  tags: { type: [String], default: [], validate: (value: string[]) => value.length <= 12 },
  coverUrl: { type: String, trim: true, maxlength: 1000, default: "" },
  audioUrl: { type: String, required: true, maxlength: 1500 },
  cloudinaryPublicId: { type: String, required: true, maxlength: 300 },
  mimeType: { type: String, required: true, maxlength: 80 },
  duration: { type: Number, required: true, min: 0 },
  waveform: { type: [Number], default: [], validate: (value: number[]) => value.length <= 600 },
  usageCount: { type: Number, default: 0, min: 0, index: true },
  active: { type: Boolean, default: true, index: true },
  deletedAt: { type: Date, default: null, index: true },
}, { timestamps: true, versionKey: false });

ijamboAudioSchema.index({ active: 1, deletedAt: 1, createdAt: -1 });
ijamboAudioSchema.index({ title: "text", artist: "text", tags: "text" });
export type IjamboAudioDocument = InferSchemaType<typeof ijamboAudioSchema> & mongoose.Document;
export const IjamboAudio = (mongoose.models.IjamboAudio ?? mongoose.model("IjamboAudio", ijamboAudioSchema)) as mongoose.Model<InferSchemaType<typeof ijamboAudioSchema>>;
