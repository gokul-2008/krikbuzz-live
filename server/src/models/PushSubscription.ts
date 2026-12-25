import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const pushKeysSchema = new Schema(
  {
    p256dh: {
      type: String,
      required: true,
      trim: true,
      minlength: 16,
      maxlength: 512,
    },
    auth: {
      type: String,
      required: true,
      trim: true,
      minlength: 8,
      maxlength: 256,
    },
  },
  { _id: false },
);

const pushSubscriptionSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    matchId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    endpoint: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    keys: {
      type: pushKeysSchema,
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

pushSubscriptionSchema.index({ endpoint: 1 }, { unique: true });
pushSubscriptionSchema.index({ matchId: 1, userId: 1 });

export type PushSubscriptionDocument = InferSchemaType<typeof pushSubscriptionSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const PushSubscription =
  (mongoose.models.PushSubscription as mongoose.Model<PushSubscriptionDocument> | undefined) ??
  mongoose.model<PushSubscriptionDocument>('PushSubscription', pushSubscriptionSchema);
