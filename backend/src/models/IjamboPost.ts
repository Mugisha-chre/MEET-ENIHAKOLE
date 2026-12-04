import mongoose, { type InferSchemaType } from "mongoose";

const layerSchema = new mongoose.Schema({
  id: { type: String, required: true, maxlength: 80 },
  type: { type: String, enum: ["text", "circle", "rectangle", "square"], default: "text" },
  source: { type: String, enum: ["reference", "caption", "tags"] },
  text: { type: String, required: function (this: any) { return this.type === "text"; }, default: "", maxlength: 500 },
  x: { type: Number, min: 0, max: 100, required: true },
  y: { type: Number, min: 0, max: 100, required: true },
  scale: { type: Number, min: 0.25, max: 4, default: 1 },
  rotation: { type: Number, min: -180, max: 180, default: 0 },
  shapeWidth: { type: Number, min: 4, max: 90 },
  shapeHeight: { type: Number, min: 2, max: 90 },
  shapeOpacity: { type: Number, min: 0, max: 1 },
  style: {
    fontFamily: { type: String, enum: ["Lora", "Manrope", "Arial", "Georgia"], default: "Lora" },
    fontSize: { type: Number, min: 2, max: 18, default: 7 },
    color: { type: String, match: /^#[0-9a-fA-F]{6}$/, default: "#ffffff" },
    align: { type: String, enum: ["left", "center", "right"], default: "center" },
    weight: { type: String, enum: ["400", "500", "600", "700", "800"], default: "700" },
  },
}, { _id: false });

const ijamboPostSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  creator: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  creatorName: { type: String, required: true, maxlength: 80 },
  backgroundId: { type: String, required: true, default: "legacy-01", index: true },
  layers: { type: [layerSchema], default: [] },
  text: { type: String, required: true, trim: true, maxlength: 500 },
  reference: { type: String, trim: true, maxlength: 100, default: "" },
  caption: { type: String, trim: true, maxlength: 500, default: "" },
  tags: { type: [String], default: [], validate: (value: string[]) => value.length <= 8 },
  audioId: { type: mongoose.Schema.Types.ObjectId, ref: "IjamboAudio", default: null },
  audioStart: { type: Number, min: 0, default: 0 },
  audioEnd: { type: Number, min: 0, default: 0 },
  audioDisplay: { type: String, enum: ["none", "chip", "sticker"], default: "chip" },
  audioChipX: { type: Number, min: 0, max: 100, default: null },
  audioChipY: { type: Number, min: 0, max: 100, default: null },
  audioChipScale: { type: Number, min: 0.3, max: 4, default: null },
  audioChipRotation: { type: Number, min: -360, max: 360, default: null },
  publishedAt: { type: Date, default: Date.now, index: true },
  updatedAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

ijamboPostSchema.index({ publishedAt: -1, _id: -1 });
export type IjamboPostDocument = InferSchemaType<typeof ijamboPostSchema> & mongoose.Document;
export const IjamboPost = (mongoose.models.IjamboPost ?? mongoose.model("IjamboPost", ijamboPostSchema)) as mongoose.Model<InferSchemaType<typeof ijamboPostSchema>>;
