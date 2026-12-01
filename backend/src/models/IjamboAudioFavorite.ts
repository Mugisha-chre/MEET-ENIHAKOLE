import mongoose, { type InferSchemaType } from "mongoose";

const favoriteSchema = new mongoose.Schema({
  audio: { type: mongoose.Schema.Types.ObjectId, ref: "IjamboAudio", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

favoriteSchema.index({ user: 1, audio: 1 }, { unique: true, name: "unique_ijambo_audio_user_favorite" });
favoriteSchema.index({ audio: 1 });
export type IjamboAudioFavoriteDocument = InferSchemaType<typeof favoriteSchema> & mongoose.Document;
export const IjamboAudioFavorite = (mongoose.models.IjamboAudioFavorite ?? mongoose.model("IjamboAudioFavorite", favoriteSchema)) as mongoose.Model<InferSchemaType<typeof favoriteSchema>>;
