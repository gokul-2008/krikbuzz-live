import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export const PREDICTION_STATUSES = ['PENDING', 'SCORED'] as const;
export type PredictionStatus = (typeof PREDICTION_STATUSES)[number];

const predictionSchema = new Schema(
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
    innings: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    over: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'over must be a non-negative integer',
      },
    },
    bucket: {
      type: String,
      enum: PREDICTION_BUCKETS,
      required: true,
    },
    status: {
      type: String,
      enum: PREDICTION_STATUSES,
      default: 'PENDING',
      required: true,
    },
    pointsAwarded: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: 'pointsAwarded must be a non-negative integer',
      },
    },
    actualRuns: {
      type: Number,
      required: false,
      min: 0,
      validate: {
        validator: (value: number | undefined) => value === undefined || Number.isInteger(value),
        message: 'actualRuns must be a non-negative integer',
      },
    },
    actualBucket: {
      type: String,
      enum: PREDICTION_BUCKETS,
      required: false,
    },
    scoredAt: {
      type: Date,
      required: false,
    },
  },
  {
    timestamps: true,
  },
);

predictionSchema.index({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true });
predictionSchema.index({ matchId: 1, innings: 1, over: 1, status: 1 });
predictionSchema.index({ matchId: 1, status: 1, userId: 1 });

export type PredictionDocument = InferSchemaType<typeof predictionSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const Prediction =
  (mongoose.models.Prediction as mongoose.Model<PredictionDocument> | undefined) ??
  mongoose.model<PredictionDocument>('Prediction', predictionSchema);
