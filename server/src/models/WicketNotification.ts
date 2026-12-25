import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const wicketNotificationSchema = new Schema(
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

wicketNotificationSchema.index({ matchId: 1, seq: 1 }, { unique: true });

export type WicketNotificationDocument = InferSchemaType<typeof wicketNotificationSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const WicketNotification =
  (mongoose.models.WicketNotification as mongoose.Model<WicketNotificationDocument> | undefined) ??
  mongoose.model<WicketNotificationDocument>('WicketNotification', wicketNotificationSchema);
