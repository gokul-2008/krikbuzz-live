import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const MODERATION_STATUSES = ['APPROVED'] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

const chatMessageSchema = new Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    userName: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 300,
    },
    moderationStatus: {
      type: String,
      enum: MODERATION_STATUSES,
      default: 'APPROVED',
      required: true,
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    timestamps: false,
  },
);

chatMessageSchema.index({ matchId: 1, createdAt: 1, _id: 1 });

export type ChatMessageDocument = InferSchemaType<typeof chatMessageSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const ChatMessage =
  (mongoose.models.ChatMessage as mongoose.Model<ChatMessageDocument> | undefined) ??
  mongoose.model<ChatMessageDocument>('ChatMessage', chatMessageSchema);
