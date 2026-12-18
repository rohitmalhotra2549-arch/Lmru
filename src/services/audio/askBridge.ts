/**
 * Transcripts inside Ask AI.
 *
 * A spoken answer is only worth having if you can hear it again. So every match
 * here carries:
 *
 *   · the recording (id, title, file name) and the **timestamp range**;
 *   · the verbatim words, from the transcript or from the user's correction —
 *     never a paraphrase, and never a sentence the engine did not produce;
 *   · whether the words are a **correction** or a **recognition**, because the two
 *     deserve different trust;
 *   · the engine's confidence *when it has one* (Vosk: none), and the language the
 *     model was loaded for — which is not a detection result and says so.
 *
 * When a recording has no transcript, the answer says that instead of pretending
 * the topic never came up.
 */

import { listAudio, getTranscript, listSegments } from './repo';
import { formatClock } from './pipeline';
import type { TranscriptMatch } from './types';

const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'what', 'was', 'were', 'did', 'does',
  'have', 'has', 'had', 'about', 'into', 'from', 'they', 'them', 'then', 'than',
  'there', 'their', 'when', 'where', 'which', 'who', 'whom', 'will', 'would',
  'could', 'should', 'been', 'being', 'our', 'your', 'his', 'her', 'its', 'all',
  'any', 'can', 'say', 'said', 'tell', 'told', 'discuss', 'discussed', 'mention',
  'mentioned', 'meeting', 'recording', 'recordings', 'audio', 'transcript',
]);

function tokensOf(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .map((token) => token.replace(/^'+|'+$/g, ''))
    .filter((token) => token.length > 2 && !STOP.has(token));
}

/** Quoted speech markers, so a question about "what did X say" finds dialogue. */
function wantsSpeech(question: string): boolean {
  return /\b(said|say|says|told|mention|talked|discussed|spoke|asked)\b/i.test(question);
}

export function searchTranscripts(input: {
  question: string;
  tokens?: string[];
  limit?: number;
}): TranscriptMatch[] {
  const limit = input.limit ?? 3;
  const question = input.question.toLowerCase();
  const tokens = (input.tokens ?? tokensOf(question)).filter((token) => token.length > 2);
  if (tokens.length === 0) return [];

  const matches: TranscriptMatch[] = [];

  for (const record of listAudio()) {
    if (record.excluded) continue;
    const transcript = getTranscript(record.id);
    if (!transcript) continue;
    const segments = listSegments(record.id).filter((row) => row.status === 'recognised');
    if (segments.length === 0) continue;

    for (const segment of segments) {
      const text = (segment.correctedText ?? segment.text).trim();
      if (!text) continue;
      const lower = text.toLowerCase();
      let score = 0;
      const reasons: string[] = [];

      for (const token of tokens) {
        if (!lower.includes(token)) continue;
        const occurrences = lower.split(token).length - 1;
        score += 16 + Math.min(10, occurrences * 2);
        reasons.push(`“${token}” is spoken in this part`);
      }
      if (score === 0) continue;

      // A name or a number in quotes is strong evidence.
      const quoted = question.match(/["“']([^"”']{3,40})["”']/);
      if (quoted && lower.includes(quoted[1].toLowerCase())) {
        score += 12;
        reasons.push('The exact phrase from the question is spoken here');
      }
      if (wantsSpeech(question) && /\b(said|says|told|asked|mentioned)\b/i.test(lower)) score += 6;
      if (segment.correctedText) {
        score += 4;
        reasons.push('You corrected this part, so the words are yours');
      }

      matches.push({
        audioId: record.id,
        transcriptId: transcript.id,
        segmentId: segment.id,
        title: record.title,
        fileName: record.fileName,
        durationSeconds: record.info.durationSeconds,
        score: Math.min(100, score),
        reasons: [...new Set(reasons)].slice(0, 3),
        excerpt: text.length > 320 ? `${text.slice(0, 317)}…` : text,
        startMs: segment.startMs,
        endMs: segment.endMs,
        contextStartMs: segment.startMs,
        contextEndMs: segment.endMs,
        corrected: segment.correctedText !== null,
        confidence: segment.confidence,
        language: segment.language,
        date: record.importedAt,
      });
    }
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** The sentence an answer adds for a transcript match. */
export function composeTranscriptAnswer(input: {
  question: string;
  matches: {
    title: string;
    excerpt: string;
    startMs: number;
    endMs: number;
    corrected: boolean;
    confidence: number | null;
  }[];
}): string | null {
  const first = input.matches[0];
  if (!first) return null;
  const parts: string[] = [
    `In “${first.title}”, at ${formatClock(first.startMs)}–${formatClock(first.endMs)}, the transcript says: “${first.excerpt.slice(0, 200)}”.`,
  ];

  const recognised = input.matches.filter((match) => !match.corrected);
  if (recognised.length > 0) {
    const confidences = recognised
      .map((match) => match.confidence)
      .filter((value): value is number => typeof value === 'number');
    parts.push(
      confidences.length > 0
        ? `Those words were recognised from speech (${Math.min(...confidences)}% confidence), so check the audio for anything that matters.`
        : 'Those words were recognised from speech and the engine reported no confidence, so check the audio for anything that matters.',
    );
  }

  if (input.matches.length > 1) {
    parts.push(
      `It also comes up at ${input.matches
        .slice(1, 3)
        .map((match) => formatClock(match.startMs))
        .join(' and ')}.`,
    );
  }
  return parts.join(' ');
}

/** What to say when a question has no transcript to answer from. */
export function transcriptSearchNotice(): string | null {
  const records = listAudio().filter((record) => !record.excluded);
  if (records.length === 0) return null;
  const transcribed = records.filter((record) => getTranscript(record.id));
  if (transcribed.length > 0) return null;
  return `No recording has been transcribed yet, so ${records.length === 1 ? 'this recording' : 'these recordings'} cannot be searched. Transcription needs the on-device engine in the Android app.`;
}

/** Recordings that exist but produced no usable words. */
export function untranscribedCount(): number {
  return listAudio().filter((record) => !record.excluded && !getTranscript(record.id)).length;
}
