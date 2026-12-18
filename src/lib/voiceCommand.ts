/**
 * Voice command understanding — a modular, deterministic local parser.
 *
 * It answers one question: given a sentence the user said, what did they want
 * the app to do, and with what fields?
 *
 *   "Remind me tomorrow at 11 AM to call Rahul"  → reminder, "Call Rahul", tomorrow 11:00
 *   "Save this: my passport expires in June"     → memory,   "My passport expires in June"
 *   "Find my travel booking"                     → search,   query "travel booking"
 *   "Create a task to finish my project"         → task,     "Finish my project", no deadline
 *
 * Deliberate rules:
 *   • It never invents a date, a time, a name or a title. When something is
 *     missing it says so (`missing`) and the UI asks.
 *   • It never guesses AM/PM: an ambiguous "at 10" comes back as
 *     `needs_meridiem` with the two choices.
 *   • It is a pure function with no I/O, so a future on-device or cloud NLU
 *     model can replace `parseVoiceCommand` behind the same result type.
 *
 * Date/time phrases come from `parseReminderText` (the same grammar the typed
 * smart-add uses), so voice and typing always agree.
 */

import type {
  ReminderCategory,
  ReminderFrequency,
  ReminderPriority,
  VoiceCommandDraft,
  VoiceIntent,
  VoiceParseResult,
} from '../types';
import { parseReminderText } from './smartReminder';

/* ---------------- intent detection ---------------- */

interface IntentRule {
  intent: VoiceIntent;
  pattern: RegExp;
}

/**
 * Order matters: the first match wins. Reminder/task phrasing beats the generic
 * "save"/"remember" wording because those sentences usually contain it too
 * ("remind me…", "create a task…").
 */
const INTENT_RULES: IntentRule[] = [
  { intent: 'reminder', pattern: /\b(remind me|reminder|remind|nudge me|wake me|alert me)\b/i },
  { intent: 'task', pattern: /\b(task|to-?do|tick off|checklist item|to finish|to complete)\b/i },
  { intent: 'search', pattern: /\b(find|search|look for|look up|where is|where are|show me)\b/i },
  {
    intent: 'ask',
    pattern:
      /\b(what|when|who|why|how|which|did i|do i|have i|am i|is my|are my|was my)\b|\?\s*$/i,
  },
  { intent: 'note', pattern: /\b(note|write down|jot|note down)\b/i },
  {
    intent: 'memory',
    pattern: /\b(remember|save this|save that|store this|keep this|my .+ (is|are|was))\b/i,
  },
];

function detectIntent(text: string): VoiceIntent {
  for (const rule of INTENT_RULES) if (rule.pattern.test(text)) return rule.intent;
  return 'unknown';
}

/* ---------------- title / query clean-up ---------------- */

/** Command preamble that should never end up in a title. */
const PREAMBLES: RegExp[] = [
  /^(?:hey|hi|okay|ok|please|can you|could you|would you)\b[,\s]*/i,
  // Note the required whitespace after "to": without it "tomorrow" would be
  // eaten as the command word plus a stray "to".
  /^(?:remind me|remind|set (?:a )?reminder|add (?:a )?reminder|create (?:a )?reminder)(?:\s+to\s+)?/i,
  /^(?:create|add|make|new)\s+(?:a\s+)?task(?:\s+to\s+)?/i,
  /^(?:create|add|make)\s+(?:a\s+)?(?:to-?do)(?:\s+to\s+)?/i,
  /^(?:add|create|make|save|write down|jot down|note down)\s+(?:a\s+)?(?:quick\s+)?note(?:\s+(?:about|that|on|for|of|say))?\s*/i,
  /^(?:save this|save that|store this|keep this)\s*[:,-]?\s*/i,
  /^(?:remember that|remember|don'?t let me forget that|note that)\s*[:,-]?\s*/i,
  /^(?:find|search for|search|look for|look up|show me)\s+(?:my|the|all|any)?\s*/i,
  /^(?:i want to|i need to|i have to)\s+/i,
];

function stripPreamble(text: string): string {
  let out = text.trim();
  let changed = true;
  let guard = 0;
  while (changed && guard < 6) {
    changed = false;
    guard += 1;
    for (const re of PREAMBLES) {
      const next = out.replace(re, '');
      if (next !== out) {
        out = next.trim();
        changed = true;
      }
    }
  }
  return out;
}

function tidy(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:–-]+|[\s,.;:–-]+$/g, '')
    .trim();
}

function capitalise(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/* ---------------- helpers ---------------- */

function isTimePhrase(text: string): boolean {
  return /\b(today|tonight|tomorrow|day after tomorrow|next week|this (morning|afternoon|evening|week)|at\s+\d|\d{1,2}\s*(am|pm)|noon|midnight|every\s+(day|week|month|year)|\d{1,2}\s+(day|week)s?\b)\b/i.test(
    text,
  );
}

function splitDescription(text: string, title: string): string | undefined {
  // "Save this: buy milk — the blue one, not the carton" keeps the clause after
  // the dash as the description instead of losing it.
  if (title === text) return undefined;
  const index = text.lastIndexOf(title);
  if (index < 0) return undefined;
  const tail = tidy(text.slice(index + title.length));
  return tail.length > 2 ? tail : undefined;
}

/**
 * Removes date/time phrases from a title. Every phrase removed here was already
 * captured in `dueAt`, so nothing is lost — this only stops titles from reading
 * like “Tomorrow at 11 AM to call Rahul”.
 */
function stripDatePhrases(text: string): string {
  return tidy(
    text
      .replace(/\b(at|around|by|on)\s+\d{1,2}(?::\d{2})?\s*(am|pm)\b/i, ' ')
      .replace(/\b(at|by|around)\s+\d{1,2}(?::\d{2})?\b/i, ' ')
      .replace(/\b(by|on|before)\s+(the\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i, ' ')
      .replace(/\b(next|this|coming)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month|year)\b/i, ' ')
      .replace(/\b(day after tomorrow|tomorrow|today|tonight)\b/i, ' ')
      .replace(/\bevery\s+(day|week|month|year|\d{1,3}\s+days?)\b/i, ' ')
      .replace(/\bin\s+\d{1,2}\s+(day|week)s?\b/i, ' ')
      .replace(/\bon\s+(the\s+)?\d{1,2}(st|nd|rd|th)\b/i, ' ')
      .replace(/\b(on\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(st|nd|rd|th)?(\s*,?\s*\d{4})?\b/i, ' ')
      .replace(/\b\d{1,2}[/-]\d{1,2}([/-]\d{2,4})?\b/, ' ')
      .replace(/\b(noon|midnight)\b/i, ' ')
      .replace(/\b(at|by|on)\s*$/i, ' '),
  );
}

/* ---------------- the parser ---------------- */

export function parseVoiceCommand(input: string, now = new Date()): VoiceParseResult {
  const raw = tidy(input);
  if (!raw) {
    return {
      status: 'unparseable',
      draft: null,
      question: 'I didn’t catch anything. Tap the microphone and speak, or type it below.',
      choices: [],
    };
  }

  const intent = detectIntent(raw);

  /* --- search / ask: the query is everything after the preamble --- */
  if (intent === 'search' || intent === 'ask') {
    const query = tidy(stripPreamble(raw)).replace(/\?+$/, '');
    if (query.length < 2) {
      return {
        status: 'needs_query',
        draft: null,
        question: intent === 'search' ? 'What should I look for?' : 'What would you like to ask?',
        choices: [],
      };
    }
    return {
      status: 'ready',
      choices: [],
      draft: {
        intent,
        title: capitalise(query),
        query,
        hasDate: false,
        hasTime: false,
        repeat: 'once',
        priority: 'medium',
        category: 'other',
        matched: [],
        notes: [],
        missing: [],
        raw,
      },
    };
  }

  /* --- reminder / task: reuse the reminder grammar for date, time, repeat --- */
  const wantsDateTime = intent === 'reminder' || intent === 'task' || intent === 'unknown';
  const parsed = parseReminderText(raw, now);

  let title = '';
  let description: string | undefined;
  let dueAt: string | undefined;
  let repeat: ReminderFrequency = 'once';
  let repeatEveryDays: number | undefined;
  let priority: ReminderPriority = 'medium';
  let category: ReminderCategory = 'other';
  const matched: string[] = [];
  const notes: string[] = [];
  const missing: VoiceCommandDraft['missing'] = [];

  if (parsed.draft) {
    ({ frequency: repeat, repeatEveryDays, priority, category } = parsed.draft);
    matched.push(...parsed.draft.matched);
    notes.push(...parsed.notes);
    // Only a date/time the user actually said is used — the parser's 9am
    // fallback is not a real phrase and must never become a saved value.
    if (parsed.draft.hasDate || parsed.draft.hasTime) dueAt = parsed.draft.dueAt;
  }

  /* --- title extraction --- */
  const stripped = tidy(stripPreamble(raw));

  if (intent === 'reminder' || intent === 'task') {
    // Prefer the clause after "to": "remind me tomorrow at 11 to call Rahul".
    const toMatch = stripped.match(/(?:^|\s)to\s+(.+)$/i);
    const body = stripDatePhrases(toMatch ? toMatch[1] : stripped.replace(/^to\s+/i, ''));
    title = tidy(body || stripDatePhrases(stripped));

    // If the sentence had no date/time phrase of its own, look at the title for
    // one ("finish my project by Friday").
    if (!dueAt) {
      const fromTitle = parseReminderText(title, now);
      if (fromTitle.draft && (fromTitle.draft.hasDate || fromTitle.draft.hasTime)) {
        dueAt = fromTitle.draft.dueAt;
        matched.push(...fromTitle.draft.matched);
      }
    }
  } else {
    // note / memory / unknown: keep the whole sentence, drop only the command
    // preamble. A colon becomes a dash so nothing the user said is lost.
    title = tidy(stripped.replace(/:\s+/, ' — '));
    description = splitDescription(raw, title);
    if (!description && dueAt) {
      // "my passport expires in June" — the date belongs to the fact, not a nudge.
      notes.push('Saved as a memory with the date you mentioned.');
    }
    // A memory is not a nudge: keep the date as an important date, not a reminder.
    repeat = 'once';
  }

  if (!title) {
    missing.push('title');
  }
  if ((intent === 'reminder' || intent === 'task') && !parsed.draft?.hasDate && wantsDateTime) {
    missing.push('date');
  }
  if (intent === 'reminder' && !parsed.draft?.hasTime) {
    missing.push('time');
  }

  const draft: VoiceCommandDraft = {
    intent: intent === 'unknown' ? 'note' : intent,
    title: capitalise(title),
    description,
    dueAt: intent === 'reminder' || intent === 'task' ? dueAt : dueAt,
    hasDate: Boolean(parsed.draft?.hasDate),
    hasTime: Boolean(parsed.draft?.hasTime),
    repeat,
    repeatEveryDays,
    priority,
    category,
    matched,
    notes,
    missing,
    raw,
  };

  if (missing.includes('title')) {
    return {
      status: 'unparseable',
      draft,
      question: 'I have the timing but not what it is about. What should I remember?',
      choices: [],
    };
  }

  // Only reminders and tasks need a time to exist as drafts; notes and memories
  // can be saved with just their text.
  if (intent === 'reminder' && parsed.status === 'needs_meridiem') {
    return {
      status: 'needs_meridiem',
      draft,
      question: parsed.question,
      choices: parsed.choices,
    };
  }
  if (intent === 'reminder' && !isTimePhrase(raw) && parsed.status === 'needs_time') {
    return {
      status: 'needs_time',
      draft,
      question: parsed.question ?? 'What time should I remind you?',
      choices: parsed.choices,
    };
  }

  return { status: 'ready', draft, choices: [] };
}

/** A short human sentence describing what will be saved. */
export function describeCommand(draft: VoiceCommandDraft): string {
  switch (draft.intent) {
    case 'reminder':
      return 'Create a reminder';
    case 'task':
      return 'Create a task';
    case 'note':
      return 'Save a quick note';
    case 'memory':
      return 'Save a memory';
    case 'search':
      return 'Search your memories';
    case 'ask':
      return 'Ask the assistant';
    default:
      return 'Save as a note';
  }
}

export const INTENT_LABEL: Record<VoiceIntent, string> = {
  reminder: 'Reminder',
  task: 'Task',
  note: 'Note',
  memory: 'Memory',
  search: 'Search',
  ask: 'Question',
  unknown: 'Note',
};

export const INTENT_ACCENT: Record<VoiceIntent, string> = {
  reminder: '#a78bfa',
  task: '#60a5fa',
  note: '#f472b6',
  memory: '#34d399',
  search: '#fbbf24',
  ask: '#38bdf8',
  unknown: '#94a3b8',
};
