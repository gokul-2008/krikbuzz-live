import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const EXTRA_TYPES = ['NONE', 'WIDE', 'NO_BALL', 'BYE', 'LEG_BYE'] as const;
export type ExtraType = (typeof EXTRA_TYPES)[number];

export const WICKET_KINDS = ['BOWLED', 'CAUGHT', 'LBW', 'RUN_OUT', 'STUMPED'] as const;
export type WicketKind = (typeof WICKET_KINDS)[number];

const nonNegativeIntField = (label: string, defaultValue?: number) => ({
  type: Number,
  required: true,
  ...(defaultValue !== undefined ? { default: defaultValue } : {}),
  min: 0,
  validate: {
    validator: Number.isInteger,
    message: `${label} must be an integer`,
  },
});

const ballRunsSchema = new Schema(
  {
    batter: nonNegativeIntField('Batter runs', 0),
    wide: nonNegativeIntField('Wide runs', 0),
    noBall: nonNegativeIntField('No-ball runs', 0),
    bye: nonNegativeIntField('Bye runs', 0),
    legBye: nonNegativeIntField('Leg-bye runs', 0),
    total: nonNegativeIntField('Total runs'),
  },
  { _id: false },
);

const wicketSchema = new Schema(
  {
    isWicket: {
      type: Boolean,
      required: true,
      default: false,
    },
    kind: {
      type: String,
      enum: WICKET_KINDS,
      required: false,
    },
    playerOut: {
      type: String,
      trim: true,
      required: false,
    },
  },
  { _id: false },
);

const ballSchema = new Schema(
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
    over: nonNegativeIntField('Over'),
    ballNumber: {
      type: Number,
      required: true,
      min: 0,
      max: 6,
      validate: {
        validator: Number.isInteger,
        message: 'ballNumber must be an integer between 0 and 6',
      },
    },
    overLabel: {
      type: String,
      required: true,
      trim: true,
    },
    batter: {
      type: String,
      required: true,
      trim: true,
    },
    bowler: {
      type: String,
      required: true,
      trim: true,
    },
    runs: {
      type: ballRunsSchema,
      required: true,
    },
    extraType: {
      type: String,
      enum: EXTRA_TYPES,
      default: 'NONE',
      required: true,
    },
    isLegal: {
      type: Boolean,
      required: true,
    },
    wicket: {
      type: wicketSchema,
      required: true,
      default: () => ({ isWicket: false }),
    },
    summary: {
      type: String,
      required: true,
      trim: true,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    timestamps: false,
  },
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, over: 1 });

export type BallDocument = InferSchemaType<typeof ballSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const Ball =
  (mongoose.models.Ball as mongoose.Model<BallDocument> | undefined) ??
  mongoose.model<BallDocument>('Ball', ballSchema);
