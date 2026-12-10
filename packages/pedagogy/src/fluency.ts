import type { FluencyBand, FluencyMetrics } from './types.ts';

/**
 * Computes Words Correct Per Minute (PCPM / WCPM), accuracy percentage,
 * and reading adaptation flag for 1st–5th grade oral reading fluency (RF-01.3).
 * Below-expected fluency triggers adaptation in Ring 2 (audio/mediated reading), never blocking (PRD §3.4).
 */
export function computeFluencyMetrics(
  wordsRead: number,
  errors: number,
  durationSec: number,
  expectedWcpmMin: number,
  expectedWcpmTarget: number,
): FluencyMetrics {
  const safeWordsRead = Math.max(0, Math.floor(wordsRead));
  const safeErrors = Math.max(0, Math.min(safeWordsRead, Math.floor(errors)));
  const safeDuration = Math.max(1, durationSec);

  const wordsCorrect = safeWordsRead - safeErrors;
  const wcpm = Math.round((wordsCorrect / safeDuration) * 60);
  const accuracyPct =
    safeWordsRead > 0 ? Math.round((wordsCorrect / safeWordsRead) * 10_000) / 10_000 : 0;

  let band: FluencyBand;
  if (wcpm < expectedWcpmMin || accuracyPct < 0.9) {
    band = 'BELOW_EXPECTED';
  } else if (wcpm < expectedWcpmTarget) {
    band = 'DEVELOPING';
  } else {
    band = 'ON_TARGET';
  }

  return {
    wordsCorrect,
    wcpm,
    accuracyPct,
    band,
    needsReadingAdaptation: band === 'BELOW_EXPECTED',
  };
}
