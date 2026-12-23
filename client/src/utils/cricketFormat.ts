import type { BallEventData } from '../types/api';

export function formatOversFromLegalBalls(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function formatBallChipText(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'W';
  }
  if (ball.extraType === 'WIDE') {
    return ball.runs.wide > 1 ? `${ball.runs.wide}Wd` : 'Wd';
  }
  if (ball.extraType === 'NO_BALL') {
    return ball.runs.total > 1 ? `${ball.runs.total}Nb` : 'Nb';
  }
  if (ball.extraType === 'BYE') {
    return `${ball.runs.bye}B`;
  }
  if (ball.extraType === 'LEG_BYE') {
    return `${ball.runs.legBye}Lb`;
  }
  return String(ball.runs.total);
}
