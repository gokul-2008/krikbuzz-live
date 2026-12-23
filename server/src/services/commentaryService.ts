import { env } from '../config/env.js';
import { Commentary, type CommentarySource } from '../models/Commentary.js';
import { liveHub } from '../websocket/liveHub.js';
import { generateBallCommentaryText, type GeminiClient } from './geminiService.js';
import type { PublicBall } from './matchService.js';
import type { ScoreboardSummary } from './scoringService.js';

export const MAX_CONCURRENT_COMMENTARY_REQUESTS = 2;

let activeCommentaryRequests = 0;
let commentaryCooldownUntilMs = 0;

export function resetCommentaryStateForTests(): void {
  activeCommentaryRequests = 0;
  commentaryCooldownUntilMs = 0;
}

export function getCommentaryCooldownRemainingMs(now = Date.now()): number {
  return Math.max(0, commentaryCooldownUntilMs - now);
}

/**
 * Selects only high-impact deliveries for Gemini commentary so ordinary balls
 * use deterministic fallback commentary and preserve API quota.
 */
export function shouldUseGeminiForBall(ball: PublicBall, scoreboard: ScoreboardSummary): boolean {
  if (ball.wicket.isWicket) {
    return true;
  }
  if (ball.runs.batter === 4 || ball.runs.batter === 6) {
    return true;
  }
  if (ball.isLegal && ball.ballNumber === 6) {
    return true;
  }
  if (scoreboard.status === 'COMPLETED' || scoreboard.status === 'INNINGS_BREAK') {
    return true;
  }
  if (ball.over === 0 && ball.ballNumber === 1 && ball.isLegal) {
    return true;
  }
  return false;
}

export interface PublicCommentary {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  overLabel: string;
  text: string;
  source: CommentarySource;
  createdAt: Date;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export function buildFallbackCommentary(
  ball: PublicBall,
  scoreboard: ScoreboardSummary,
): string {
  const inn = scoreboard.innings.find((item) => item.inningsNumber === ball.innings);
  const scorePart = inn ? ` (${inn.battingTeam} ${inn.runs}/${inn.wickets}, ${inn.overs} ov)` : '';

  if (ball.wicket.isWicket) {
    const kindLabel = ball.wicket.kind ? ball.wicket.kind.toLowerCase().replace('_', ' ') : 'out';
    const outName = ball.wicket.playerOut ?? ball.batter;
    return `${ball.overLabel} WICKET! ${outName} is ${kindLabel} off ${ball.bowler}!${scorePart}`;
  }

  if (ball.extraType === 'WIDE') {
    return `${ball.overLabel} ${ball.bowler} bowls a wide, ${ball.runs.total} extra(s) added.${scorePart}`;
  }

  if (ball.extraType === 'NO_BALL') {
    return `${ball.overLabel} No-ball from ${ball.bowler}, ${ball.runs.total} run(s) from the delivery.${scorePart}`;
  }

  return `${ball.overLabel} ${ball.bowler} to ${ball.batter}: ${ball.summary}${scorePart}`;
}

export async function generateAndPublishCommentary(
  matchId: string,
  ball: PublicBall,
  scoreboard: ScoreboardSummary,
  clientOverride?: GeminiClient,
  options: { now?: number; cooldownMs?: number } = {},
): Promise<PublicCommentary | null> {
  const normalizedMatchId = matchId.trim();

  const existing = await Commentary.findOne({
    matchId: normalizedMatchId,
    seq: ball.seq,
  })
    .select('seq')
    .lean();

  if (existing) {
    return null;
  }

  const now = options.now ?? Date.now();
  const cooldownMs = options.cooldownMs ?? env.GEMINI_COMMENTARY_COOLDOWN_MS;
  const isInCooldown = now < commentaryCooldownUntilMs;

  let aiResult = null;
  if (
    !isInCooldown &&
    shouldUseGeminiForBall(ball, scoreboard) &&
    activeCommentaryRequests < MAX_CONCURRENT_COMMENTARY_REQUESTS
  ) {
    activeCommentaryRequests += 1;
    try {
      aiResult = await generateBallCommentaryText(
        {
          ball,
          scoreboard,
          onRateLimited: () => {
            if (cooldownMs > 0) {
              commentaryCooldownUntilMs = Math.max(commentaryCooldownUntilMs, now + cooldownMs);
            }
          },
        },
        clientOverride,
      );
    } finally {
      activeCommentaryRequests -= 1;
    }
  }
  const text = aiResult?.text ?? buildFallbackCommentary(ball, scoreboard);
  const source: CommentarySource = aiResult ? 'GEMINI' : 'FALLBACK';
  const createdAt = new Date();

  try {
    await Commentary.create({
      matchId: normalizedMatchId,
      seq: ball.seq,
      innings: ball.innings,
      overLabel: ball.overLabel,
      text,
      source,
      createdAt,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return null;
    }
    throw error;
  }

  const publicCommentary: PublicCommentary = {
    matchId: normalizedMatchId,
    seq: ball.seq,
    innings: ball.innings,
    overLabel: ball.overLabel,
    text,
    source,
    createdAt,
  };

  liveHub.broadcastEvent(normalizedMatchId, {
    type: 'commentary',
    seq: ball.seq,
    matchId: normalizedMatchId,
    commentary: publicCommentary,
  });

  return publicCommentary;
}
