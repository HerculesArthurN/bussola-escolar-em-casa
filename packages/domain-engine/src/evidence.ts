import { computePayloadHashHex } from './hash.ts';
import { compareOrderedEvents, parseIsoMs } from './time.ts';
import {
  RULES_VERSION,
  type AttemptEventInput,
  type EvidenceAnnotation,
  type ItemDefinition,
} from './types.ts';

/**
 * Looks up the expected duration in milliseconds for a given student age.
 */
export function resolveExpectedDurationMs(
  expectedDurationMsByAge: Readonly<Record<string, number>>,
  studentAgeYears: number,
): number | null {
  const exact = expectedDurationMsByAge[String(studentAgeYears)];
  if (typeof exact === 'number' && exact > 0) {
    return exact;
  }

  for (const [key, value] of Object.entries(expectedDurationMsByAge)) {
    if (typeof value !== 'number' || value <= 0) continue;
    const rangeMatch = /^(\d+)-(\d+)$/.exec(key);
    if (rangeMatch) {
      const min = Number(rangeMatch[1]);
      const max = Number(rangeMatch[2]);
      if (studentAgeYears >= min && studentAgeYears <= max) {
        return value;
      }
    }
  }

  const defaultVal = expectedDurationMsByAge['default'];
  return typeof defaultVal === 'number' && defaultVal > 0 ? defaultVal : null;
}

/**
 * Evaluates raw response against an item definition and returns correctness + misconception.
 */
function gradeAttempt(
  attempt: AttemptEventInput,
  item: ItemDefinition | undefined,
): { isCorrect: boolean; misconceptionCode: string | null } {
  if (!item) {
    return { isCorrect: false, misconceptionCode: null };
  }

  if (attempt.chosenOptionKey !== null) {
    const chosen = item.options.find((opt) => opt.optionKey === attempt.chosenOptionKey);
    if (!chosen) {
      return { isCorrect: false, misconceptionCode: null };
    }
    return {
      isCorrect: chosen.isCorrect,
      misconceptionCode: chosen.isCorrect ? null : chosen.misconceptionCode,
    };
  }

  if (attempt.rawResponse !== null && item.answerSpec !== null) {
    if (item.answerSpec.kind === 'exact') {
      const actual =
        typeof attempt.rawResponse === 'string' || typeof attempt.rawResponse === 'number'
          ? String(attempt.rawResponse).trim()
          : '';
      return {
        isCorrect: actual === item.answerSpec.expected.trim(),
        misconceptionCode: null,
      };
    }
    if (item.answerSpec.kind === 'numeric') {
      const actual =
        typeof attempt.rawResponse === 'number'
          ? attempt.rawResponse
          : typeof attempt.rawResponse === 'string'
            ? Number(attempt.rawResponse)
            : Number.NaN;
      const tol = item.answerSpec.tolerance ?? 1e-6;
      const isCorrect =
        Number.isFinite(actual) && Math.abs(actual - item.answerSpec.expected) <= tol;
      return { isCorrect, misconceptionCode: null };
    }
  }

  return { isCorrect: false, misconceptionCode: null };
}

/**
 * Annotates all attempts across sessions purely from immutable facts and item definitions.
 * Guess pattern detection runs per session across skills (>= 3 consecutive fast answers).
 */
export function annotateAttempts(
  attempts: readonly AttemptEventInput[],
  itemsByRevision: ReadonlyMap<string, ItemDefinition>,
  studentAgeYears: number,
  rulesVersion: string = RULES_VERSION,
): EvidenceAnnotation[] {
  const bySession = new Map<string, AttemptEventInput[]>();
  for (const attempt of attempts) {
    const list = bySession.get(attempt.sessionId);
    if (list) {
      list.push(attempt);
    } else {
      bySession.set(attempt.sessionId, [attempt]);
    }
  }

  const annotations: EvidenceAnnotation[] = [];

  for (const sessionAttempts of bySession.values()) {
    const ordered = [...sessionAttempts].sort(compareOrderedEvents);
    const guessFlags = new Array<boolean>(ordered.length).fill(false);

    let fastStreak: number[] = [];
    const flushStreak = () => {
      if (fastStreak.length >= 3) {
        for (const idx of fastStreak) {
          guessFlags[idx] = true;
        }
      }
      fastStreak = [];
    };

    for (let i = 0; i < ordered.length; i++) {
      const attempt = ordered[i]!;
      const item = itemsByRevision.get(`${attempt.itemKey}:${attempt.itemRevision}`);
      const baseMs = item
        ? (item.empiricalMedianMs ??
          resolveExpectedDurationMs(item.expectedDurationMsByAge, studentAgeYears))
        : null;

      const fastLimitMs = baseMs !== null && baseMs > 0 ? 0.25 * baseMs : null;
      if (fastLimitMs !== null && attempt.responseTimeMs < fastLimitMs) {
        fastStreak.push(i);
      } else {
        flushStreak();
      }
    }
    flushStreak();

    for (let i = 0; i < ordered.length; i++) {
      const attempt = ordered[i]!;
      const item = itemsByRevision.get(`${attempt.itemKey}:${attempt.itemRevision}`);
      const { isCorrect, misconceptionCode } = gradeAttempt(attempt, item);
      const isGuessPattern = guessFlags[i] ?? false;
      const isContentQuarantined =
        item?.reviewStatus === 'QUARANTINED' && item.quarantineReason === 'CONTENT_ERROR';

      const isValidEvidence =
        !attempt.hintUsed && !attempt.withHelp && !isGuessPattern && !isContentQuarantined;

      annotations.push({
        studentId: attempt.studentId,
        eventId: attempt.eventId,
        sessionId: attempt.sessionId,
        assessmentId: attempt.assessmentId,
        skillKey: attempt.skillKey,
        effectiveAt: attempt.effectiveAt,
        isCorrect,
        misconceptionCode,
        isGuessPattern,
        isValidEvidence,
        rulesVersion,
      });
    }
  }

  annotations.sort((a, b) => {
    const t = parseIsoMs(a.effectiveAt) - parseIsoMs(b.effectiveAt);
    if (t !== 0) return t;
    if (a.eventId < b.eventId) return -1;
    if (a.eventId > b.eventId) return 1;
    return 0;
  });

  // Reference computePayloadHashHex in module graph only when needed; keep tree clean.
  void computePayloadHashHex;

  return annotations;
}
