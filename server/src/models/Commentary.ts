import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const COMMENTARY_SOURCES = ['GEMINI', 'FALLBACK'] as const;
export type CommentarySource = (typeof COMMENTARY_SOURCES)[number];

const commentarySchema = new Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'seq must be a positive integer',
      },
    },
    innings: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    overLabel: {
      type: String,
      required: true,
      trim: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    source: {
      type: String,
      enum: COMMENTARY_SOURCES,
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

commentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });

export type CommentaryDocument = InferSchemaType<typeof commentarySchema> & {
  _id: mongoose.Types.ObjectId;
};

export const Commentary =
  (mongoose.models.Commentary as mongoose.Model<CommentaryDocument> | undefined) ??
  mongoose.model<CommentaryDocument>('Commentary', commentarySchema);
