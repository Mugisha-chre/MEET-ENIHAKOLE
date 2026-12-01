import mongoose, { type InferSchemaType } from "mongoose";

const ijamboLikeSchema = new mongoose.Schema({
  post: { type: String, ref: "IjamboPost", required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });

ijamboLikeSchema.index({ post: 1, user: 1 }, { unique: true, name: "unique_ijambo_post_user_like" });
ijamboLikeSchema.index({ user: 1 });
export type IjamboLikeDocument = InferSchemaType<typeof ijamboLikeSchema> & mongoose.Document;
export const IjamboLike = (mongoose.models.IjamboLike ?? mongoose.model("IjamboLike", ijamboLikeSchema)) as mongoose.Model<InferSchemaType<typeof ijamboLikeSchema>>;
