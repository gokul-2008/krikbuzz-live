import mongoose, { Schema, type InferSchemaType } from 'mongoose';

export const MATCH_FORMATS = ['T20', 'ODI'] as const;
export type MatchFormat = (typeof MATCH_FORMATS)[number];

export const MATCH_STATUSES = ['UPCOMING', 'LIVE', 'INNINGS_BREAK', 'COMPLETED'] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

const teamSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 80,
    },
    shortName: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
      minlength: 2,
      maxlength: 10,
    },
  },
  { _id: false },
);

const inningsStateSchema = new Schema(
  {
    inningsNumber: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    battingTeam: {
      type: String,
      required: true,
      trim: true,
    },
    bowlingTeam: {
      type: String,
      required: true,
      trim: true,
    },
    runs: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'Runs must be an integer',
      },
    },
    wickets: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      max: 10,
      validate: {
        validator: Number.isInteger,
        message: 'Wickets must be an integer',
      },
    },
    legalBalls: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'Legal balls must be an integer',
      },
    },
    startedOver: {
      type: Number,
      required: true,
      default: -1,
      min: -1,
      validate: {
        validator: Number.isInteger,
        message: 'startedOver must be an integer >= -1',
      },
    },
    target: {
      type: Number,
      required: false,
      min: 1,
      validate: {
        validator: (value: number | undefined) => value === undefined || Number.isInteger(value),
        message: 'Target must be an integer',
      },
    },
  },
  { _id: false },
);

const matchSchema = new Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 64,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 120,
    },
    format: {
      type: String,
      enum: MATCH_FORMATS,
      default: 'T20',
      required: true,
    },
    teams: {
      type: new Schema(
        {
          teamA: { type: teamSchema, required: true },
          teamB: { type: teamSchema, required: true },
        },
        { _id: false },
      ),
      required: true,
    },
    status: {
      type: String,
      enum: MATCH_STATUSES,
      default: 'LIVE',
      required: true,
    },
    isDemo: {
      type: Boolean,
      default: false,
      required: true,
    },
    currentInnings: {
      type: Number,
      enum: [1, 2],
      default: 1,
      required: true,
    },
    lastSeq: {
      type: Number,
      default: 0,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'lastSeq must be an integer',
      },
    },
    cycleStartSeq: {
      type: Number,
      default: 0,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'cycleStartSeq must be an integer',
      },
    },
    maxOvers: {
      type: Number,
      default: 20,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'maxOvers must be an integer',
      },
    },
    innings: {
      type: [inningsStateSchema],
      default: [],
      required: true,
      validate: {
        validator: (items: unknown[]) => items.length <= 2,
        message: 'A match can have at most two innings records',
      },
    },
  },
  {
    timestamps: true,
  },
);

matchSchema.index({ matchId: 1 }, { unique: true });
matchSchema.index({ isDemo: 1, status: 1 });

export type MatchDocument = InferSchemaType<typeof matchSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const Match =
  (mongoose.models.Match as mongoose.Model<MatchDocument> | undefined) ??
  mongoose.model<MatchDocument>('Match', matchSchema);
