/**
 * Honesty guards.
 *
 * Some questions can never be answered from local data — not because retrieval
 * failed, but because the thing being asked about was never captured (a Google
 * account, a search log). Those get a fixed, explicit refusal instead of a
 * search that quietly returns nothing, so the user is never left wondering
 * whether the answer exists somewhere.
 */

export interface GuardAnswer {
  text: string;
  intent: string;
}

const GOOGLE =
  /\bgoogle\b/i;
const SEARCHISH =
  /\b(search(es|ed|ing)?|activity|history|look(ed)? up|lookups?)\b/i;
const SEARCH_LOGISH =
  /\b(search(es|ed|ing)?|history|recent searches?)\b/i;

export function honestyGuard(question: string): GuardAnswer | null {
  const q = question.trim();

  if (GOOGLE.test(q) && SEARCHISH.test(q)) {
    return {
      text:
        'Google Activity isn’t connected in this build, so I can’t see your Google searches. Nothing from Google is stored on this device — I can only read the memories you save here yourself.',
      intent: 'unsupported-source',
    };
  }

  if (SEARCH_LOGISH.test(q) && /\b(last week|today|yesterday|recently|my)\b/i.test(q)) {
    return {
      text:
        'Search history is not stored on this device. LMRU keeps no log of what you search for, so there is no history for me to read back — I won’t invent one.',
      intent: 'unsupported-source',
    };
  }

  return null;
}
