/**
 * Stage 5: entity detection — rules only.
 *
 * The design principle is *conservative*: a candidate is accepted only when the
 * text itself carries a cue (a preposition like "with", a suffix like "Ltd", a
 * camel-case product name, a known city). There is no guessing, no name
 * database lookup, and no attempt to infer relationships ("Rahul is my
 * brother") — LMRU only records what the sentence literally contains.
 *
 * Every mention keeps the exact phrase that justified it, so the UI can show
 * "Person · Rahul — from 'with Rahul'" and the user can rename, merge or delete
 * anything that is wrong.
 */

import type { Entity, EntityMention, EntityType, ExtractedDate } from '../../types';
import type { EntityExtractionService } from '../interfaces';
import { loadEntities, loadRecords, saveEntities, saveRecords } from './store';
import { findEventNoun } from './dates';
import { matchKey } from './text';

/** Words that look like names but are not. */
const NON_NAMES = new Set(
  [
    'the', 'this', 'that', 'these', 'those', 'there', 'then', 'they', 'their',
    'i', 'we', 'our', 'you', 'my', 'me', 'it', 'its', 'he', 'she', 'his', 'her',
    'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
    'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
    'september', 'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr',
    'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
    'today', 'tomorrow', 'yesterday', 'next', 'last', 'week', 'month', 'year',
    'note', 'notes', 'reminder', 'memory', 'idea', 'update', 'summary', 'todo',
    // Meetings and artefacts are the most common false "people" in real notes:
    // "Kickoff call with…", "Standup with…", "Review with…".
    'kickoff', 'kick-off', 'kickoffs', 'standup', 'stand-up', 'standups', 'sync',
    'syncs', 'review', 'reviews', 'retro', 'retrospective', 'meeting', 'meetings',
    'call', 'calls', 'demo', 'demos', 'launch', 'onboarding', 'pricing', 'deploy',
    'release', 'sprint', 'invoice', 'invoices', 'interview', 'workshop', 'training',
    'presentation', 'proposal', 'contract', 'budget', 'deadline', 'appointment',
    'booking', 'ticket', 'order', 'delivery', 'payment', 'renewal', 'visit',
    'trip', 'travel', 'project', 'projects', 'team', 'client', 'customer',
    'lmru', 'ok', 'okay', 'yes', 'no', 'if', 'when', 'after', 'before', 'and',
    'but', 'or', 'so', 'because', 'also', 'please', 'thanks', 'thank',
  ].map((w) => w.toLowerCase()),
);

/** Cities/regions recognised as places without needing further context. */
const PLACE_LEXICON = new Set(
  [
    'mumbai', 'delhi', 'new delhi', 'bengaluru', 'bangalore', 'pune', 'chennai',
    'kolkata', 'hyderabad', 'ahmedabad', 'jaipur', 'lucknow', 'chandigarh',
    'ludhiana', 'amritsar', 'goa', 'kochi', 'indore', 'bhopal', 'nagpur',
    'gurgaon', 'gurugram', 'noida', 'shimla', 'manali', 'rishikesh', 'varanasi',
    'london', 'paris', 'berlin', 'rome', 'madrid', 'lisbon', 'amsterdam',
    'dubai', 'abu dhabi', 'doha', 'singapore', 'bangkok', 'tokyo', 'seoul',
    'sydney', 'melbourne', 'toronto', 'vancouver', 'new york', 'boston',
    'seattle', 'austin', 'chicago', 'san francisco', 'los angeles', 'miami',
    'zurich', 'vienna', 'prague', 'istanbul', 'cairo', 'nairobi', 'cape town',
  ].map((p) => p.toLowerCase()),
);

/** Place cues: a capitalised phrase immediately followed by one of these. */
const PLACE_CUES = [
  'street', 'st', 'road', 'rd', 'avenue', 'lane', 'marg', 'nagar', 'colony',
  'chowk', 'hotel', 'cafe', 'café', 'restaurant', 'airport', 'station', 'mall',
  'market', 'hospital', 'clinic', 'park', 'beach', 'office', 'tower', 'plaza',
  'museum', 'temple', 'gurudwara', 'church', 'mosque', 'school', 'college',
  'university', 'campus', 'stadium', 'library',
];

/** Brands recognised only when they literally appear in the text. */
const BRAND_LEXICON = new Set(
  [
    'google', 'apple', 'microsoft', 'amazon', 'samsung', 'oneplus', 'xiaomi',
    'nike', 'adidas', 'puma', 'zomato', 'swiggy', 'flipkart', 'myntra', 'uber',
    'ola', 'rapido', 'airtel', 'jio', 'vodafone', 'netflix', 'spotify', 'youtube',
    'whatsapp', 'instagram', 'telegram', 'notion', 'figma', 'slack', 'canva',
    'paytm', 'phonepe', 'gpay', 'irctc', 'makemytrip', 'facebook', 'linkedin',
  ].map((b) => b.toLowerCase()),
);

const ORG_SUFFIX =
  /([A-Z][A-Za-z&.'-]*(?:\s+[A-Z][A-Za-z&.'-]*){0,2})\s+(Ltd|Limited|Inc|LLC|Pvt|Private|Corporation|Corp|Bank|Hospital|University|Institute|College|Company|Airlines|Airways|Labs|Studio)\b/g;

/** Cues that put a name in the "person" slot of a sentence. */
/**
 * Words that commonly follow a name cue but are not part of a name. Without
 * this, "with Rahul Discussed the app" would produce a person called
 * "Rahul Discussed".
 */
const NOT_NAME_TAIL = new Set(
  [
    'discussed', 'reviewed', 'asked', 'asks', 'said', 'says', 'told', 'wants',
    'wanted', 'needs', 'needed', 'agreed', 'agrees', 'confirmed', 'mentioned',
    'shared', 'sent', 'called', 'will', 'would', 'should', 'can', 'could',
    'has', 'had', 'is', 'was', 'and', 'but', 'the', 'a', 'an', 'to', 'on',
    'at', 'in', 'for', 'about', 'that', 'this', 'he', 'she', 'they', 'we',
    'requested', 'suggested', 'prefers', 'likes', 'approved', 'rejected',
    'replied', 'wrote', 'noted', 'added', 'fixed', 'shipped', 'delivered',
  ].map((w) => w.toLowerCase()),
);

/** Function words that must never become a topic. */
const TOPIC_STOP = new Set([
  'with', 'from', 'that', 'this', 'these', 'those', 'there', 'then', 'than',
  'them', 'they', 'their', 'what', 'when', 'where', 'which', 'while', 'will',
  'would', 'could', 'should', 'have', 'has', 'had', 'been', 'being', 'were',
  'was', 'are', 'into', 'onto', 'over', 'under', 'also', 'just', 'more',
  'most', 'some', 'such', 'very', 'your', 'about', 'after', 'before', 'again',
  'because', 'between', 'through', 'during', 'every', 'other', 'same',
  'here', 'now', 'today', 'does', 'did', 'done', 'doing', 'make', 'made',
  'like', 'want', 'wants', 'need', 'needs', 'said', 'says', 'told', 'ask',
  'asked', 'first', 'next', 'last', 'then', 'once', 'only', 'much', 'many',
  // common verbs — a topic should be a subject, not an action
  'discussed', 'reviewed', 'agreed', 'agrees', 'wants', 'needs', 'owns',
  'mentioned', 'shared', 'sent', 'confirmed', 'requested', 'suggested',
  'prefers', 'likes', 'approved', 'added', 'fixed', 'shipped', 'delivered',
  'met', 'called', 'emailed', 'messaged', 'pinged', 'paid', 'spoke', 'talked',
  'decided', 'thinks', 'thought', 'feels', 'wrote', 'noted', 'replied',
]);

/** Cues that put a name in the "person" slot of a sentence. */
const PERSON_CUE =
  /\b(?:with|met|call|called|calling|email|emailed|message|messaged|told|asked|thanks|thank|ping|pinged|spoke to|talk to|talked to|paid|sent)\b/gi;

/** A capitalised, lower-rest word — the shape of a first or last name. */
const NAME_WORD = /^[A-Z][a-z]{1,15}$/;

const POSSESSIVE = /\b([A-Z][a-z]{2,15})(?:'s|’s)\s/g;

const CAMEL = /\b([A-Z][a-z]+[A-Z][A-Za-z0-9]{1,24})\b/g;

const PROJECT_CUES = /\b(app|project|platform|product|tool|website|site|dashboard|service|api|prototype|build)\b/i;

const QUOTED = /["“']([A-Z][A-Za-z0-9][A-Za-z0-9 .-]{1,30})["”']/g;

/**
 * Read the name (or coordinated names) that follow a person cue.
 *
 * "with Rahul and Priya on 12 December" → Rahul, Priya
 * "with Rahul Sharma"                   → Rahul Sharma
 * "with Rahul Discussed the app"        → Rahul  (Discussed is a verb, not a surname)
 */
function namesAfterCue(text: string, from: number): string[] {
  // A name ends at the end of its sentence. Without this, "Review with Meera" /
  // "Review with Meera Iyer" (two lines) produced a person called "Meera Review".
  const window = text.slice(from, from + 80).split(/[.!?\n\r]|\s{2,}/)[0] ?? '';
  // Tokens with separators kept separate so "Rahul and Priya" splits cleanly.
  const tokens = window
    .split(/(\s+|[,;/]+)/)
    .map((token) => token.trim())
    .filter(Boolean);

  const isName = (word: string | undefined) =>
    Boolean(
      word &&
        NAME_WORD.test(word) &&
        !NON_NAMES.has(word.toLowerCase()) &&
        !NOT_NAME_TAIL.has(word.toLowerCase()),
    );

  const names: string[] = [];
  let index = 0;

  while (index < tokens.length) {
    const word = tokens[index];
    if (!isName(word)) break;

    const next = tokens[index + 1];

    // Coordinated names: "Rahul and Priya", "Rahul, Priya", "Rahul & Priya".
    if (next === 'and' || next === '&' || next === ',' || next === '/' || next === ';') {
      names.push(word);
      index += 2;
      continue;
    }

    // A second capitalised word is a surname only when it is not a verb.
    if (isName(next)) {
      names.push(`${word} ${next}`);
      break;
    }

    names.push(word);
    break;
  }

  return names.map((n) => trimNameTail(n)).filter(Boolean);
}

interface Candidate {
  type: EntityType;
  name: string;
  key: string;
  evidence: string;
  confidence: number;
}

function cleanName(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(/[.,;:]+$/, '').trim();
}

/** Trim trailing verbs/conjunctions that a cue regex may have swallowed. */
function trimNameTail(name: string): string {
  const words = cleanName(name).split(' ');
  while (words.length > 1 && NOT_NAME_TAIL.has(words[words.length - 1].toLowerCase())) {
    words.pop();
  }
  return words.join(' ');
}

function pushCandidate(list: Candidate[], candidate: Candidate): void {
  const key = `${candidate.type}:${candidate.key}`;
  const existing = list.find((c) => `${c.type}:${c.key}` === key);
  if (existing) {
    if (candidate.confidence > existing.confidence) {
      existing.confidence = candidate.confidence;
      existing.evidence = candidate.evidence;
    }
    return;
  }
  list.push(candidate);
}

/**
 * Detect entities in a memory's text. `dates` are passed in so the event stage can
 * require real temporal context before it names an event.
 */
export function detectEntities(
  text: string,
  title: string,
  dates: ExtractedDate[],
): EntityMention[] {
  const candidates: Candidate[] = [];

  /* ---------- organisations (suffix-driven) ---------- */
  for (const match of text.matchAll(ORG_SUFFIX)) {
    const name = cleanName(`${match[1]} ${match[2]}`);
    if (!name || name.length < 4) continue;
    pushCandidate(candidates, {
      type: 'organisation',
      name,
      key: matchKey(name),
      evidence: match[0].trim(),
      confidence: 80,
    });
  }

  /* ---------- brands (lexicon, literal mentions only) ---------- */
  for (const brand of BRAND_LEXICON) {
    if (!new RegExp(`\\b${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) continue;
    const display = text.match(new RegExp(`\\b(${brand})\\b`, 'i'))?.[1] ?? brand;
    pushCandidate(candidates, {
      type: 'brand',
      name: display.charAt(0).toUpperCase() + display.slice(1),
      key: brand,
      evidence: display,
      confidence: 78,
    });
  }

  /* ---------- projects: camel-case product names and quoted names ---------- */
  const hasProjectCue = PROJECT_CUES.test(text);
  for (const match of text.matchAll(CAMEL)) {
    const name = cleanName(match[1]);
    if (name.length < 4) continue;
    pushCandidate(candidates, {
      type: hasProjectCue ? 'project' : 'product',
      name,
      key: matchKey(name),
      evidence: name,
      confidence: hasProjectCue ? 72 : 62,
    });
  }
  for (const match of text.matchAll(QUOTED)) {
    const name = cleanName(match[1]);
    if (name.length < 3 || NON_NAMES.has(name.toLowerCase())) continue;
    pushCandidate(candidates, {
      type: 'project',
      name,
      key: matchKey(name),
      evidence: `“${name}”`,
      confidence: 58,
    });
  }

  /* ---------- people ---------- */
  for (const match of text.matchAll(PERSON_CUE)) {
    const cueStart = match.index ?? 0;
    const after = cueStart + match[0].length;
    for (const name of namesAfterCue(text, after)) {
      const key = matchKey(name);
      if (!key || NON_NAMES.has(name.toLowerCase()) || NON_NAMES.has(key)) continue;
      // A cue word can be followed by a city or a brand — those are not people.
      if (PLACE_LEXICON.has(key) || BRAND_LEXICON.has(key)) continue;
      pushCandidate(candidates, {
        type: 'person',
        name,
        key,
        evidence: cleanName(`${match[0]} ${name}`).slice(0, 60),
        confidence: 72,
      });
    }
  }
  for (const match of text.matchAll(POSSESSIVE)) {
    const name = trimNameTail(match[1]);
    const key = matchKey(name);
    if (!name || NON_NAMES.has(name.toLowerCase()) || PLACE_LEXICON.has(key)) continue;
    pushCandidate(candidates, {
      type: 'person',
      name,
      key,
      evidence: match[0].trim(),
      confidence: 60,
    });
  }

  /* ---------- places ---------- */
  for (const match of text.matchAll(/\b(?:at|in|to|near|from|via)\s+([A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?)/g)) {
    const name = cleanName(match[1]);
    const key = matchKey(name);
    if (!name) continue;
    const nextWord = text.slice((match.index ?? 0) + match[0].length).trim().split(/[\s,.]/)[0]?.toLowerCase() ?? '';
    const afterCue = PLACE_CUES.includes(nextWord);
    const known = PLACE_LEXICON.has(key);
    if (!known && !afterCue) continue;
    if (candidates.some((c) => c.type === 'person' && c.key === key)) continue;
    pushCandidate(candidates, {
      type: 'place',
      name,
      key,
      evidence: match[0].trim(),
      confidence: known ? 62 : 50,
    });
  }

  /* ---------- events: an event noun plus real context ---------- */
  const event = findEventNoun(text);
  if (event) {
    const project = candidates.find((c) => c.type === 'project' || c.type === 'product');
    const person = candidates.find((c) => c.type === 'person');
    const hasContext = dates.length > 0 || Boolean(project);
    if (hasContext) {
      const name = project
        ? `${project.name} ${event.noun}`
        : person
          ? `${event.noun} with ${person.name}`
          : null;
      if (name) {
        pushCandidate(candidates, {
          type: 'event',
          name,
          key: matchKey(name),
          evidence: event.sentence || event.noun,
          confidence: 55,
        });
      }
    }
  }

  /* ---------- topics: repeated or title words ---------- */
  const blocked = new Set(
    candidates.map((c) => matchKey(c.name)).flatMap((k) => k.split(' ')),
  );
  const counts = new Map<string, { display: string; count: number; inTitle: boolean }>();
  // Original word forms are kept so a topic reads the way the user wrote it.
  for (const rawToken of text.split(/[^A-Za-z0-9]+/)) {
    const token = rawToken.toLowerCase();
    if (token.length < 4 || NON_NAMES.has(token) || TOPIC_STOP.has(token)) continue;
    if (blocked.has(token)) continue;
    if (/^\d+$/.test(token)) continue;
    const entry = counts.get(token) ?? { display: rawToken, count: 0, inTitle: false };
    entry.count += 1;
    if (title.toLowerCase().includes(token)) {
      entry.inTitle = true;
      // Prefer the way the title spells it — that is how the user named the thing.
      const titleWord = title.match(new RegExp(`\\b${token}\\b`, 'i'))?.[0];
      if (titleWord) entry.display = titleWord;
    }
    counts.set(token, entry);
  }
  // A topic has to be *repeated*: one title word is not evidence of a theme.
  const topics = [...counts.entries()]
    .filter(([, v]) => v.count >= 2)
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .slice(0, 3);
  for (const [token, value] of topics) {
    pushCandidate(candidates, {
      type: 'topic',
      name: value.display,
      key: token,
      evidence: `${value.count} mention${value.count === 1 ? '' : 's'}`,
      confidence: 44,
    });
  }

  return candidates.map((c) => ({
    entityId: `ent_${c.type}_${c.key.replace(/\s+/g, '-')}`,
    type: c.type,
    name: c.name,
    evidence: c.evidence,
    confidence: c.confidence,
  }));
}

/** Entity id is deterministic, so the same name is one node — never a duplicate. */
export function entityIdFor(type: EntityType, name: string): string {
  return `ent_${type}_${matchKey(name).replace(/\s+/g, '-')}`;
}

/**
 * The entity table itself: listing, renaming, merging and deleting.
 *
 * Renaming keeps the original spelling as an alias so future mentions still
 * resolve to the same entity; merging folds one entity's memories into another
 * and removes the duplicate; deleting removes the mentions from every memory
 * record so the graph cannot keep showing something the user removed.
 */
export class LocalEntityExtractionService implements EntityExtractionService {
  detect(text: string, title: string, dates: ExtractedDate[]): EntityMention[] {
    return detectEntities(text, title, dates);
  }

  async list(): Promise<Entity[]> {
    return [...loadEntities()].sort(
      (a, b) => b.memoryIds.length - a.memoryIds.length || a.name.localeCompare(b.name),
    );
  }

  async rename(id: string, name: string): Promise<Entity | null> {
    const clean = name.trim().slice(0, 60);
    if (!clean) return null;
    const entities = loadEntities();
    const entity = entities.find((e) => e.id === id);
    if (!entity) return null;

    const newKey = matchKey(clean);
    const clash = entities.find((e) => e.id !== id && e.type === entity.type && e.key === newKey);
    if (clash) return this.merge(id, clash.id);

    if (entity.name !== clean && !entity.aliases.includes(entity.name)) {
      entity.aliases.push(entity.name);
    }
    entity.name = clean;
    entity.key = newKey;
    entity.origin = 'user';
    entity.verified = true;
    entity.updatedAt = new Date().toISOString();
    saveEntities(entities);

    // Mentions keep pointing at the same id, but show the corrected name.
    const records = loadRecords();
    let touched = false;
    for (const record of Object.values(records)) {
      for (const mention of record.entities) {
        if (mention.entityId !== id) continue;
        mention.name = clean;
        touched = true;
      }
    }
    if (touched) saveRecords(records);
    return entity;
  }

  async merge(fromId: string, intoId: string): Promise<Entity | null> {
    if (fromId === intoId) return null;
    const entities = loadEntities();
    const from = entities.find((e) => e.id === fromId);
    const into = entities.find((e) => e.id === intoId);
    if (!from || !into) return null;

    into.memoryIds = [...new Set([...into.memoryIds, ...from.memoryIds])];
    into.mentions = into.memoryIds.length;
    into.aliases = [...new Set([...into.aliases, from.name, ...from.aliases])].filter(
      (alias) => alias !== into.name,
    );
    into.origin = 'user';
    into.verified = true;
    into.updatedAt = new Date().toISOString();

    saveEntities(entities.filter((e) => e.id !== fromId));

    // Re-point every mention of the merged entity, and drop the duplicate.
    const records = loadRecords();
    for (const record of Object.values(records)) {
      record.entities = record.entities
        .filter((m) => !(m.entityId === fromId && record.entities.some((other) => other.entityId === intoId)))
        .map((m) => (m.entityId === fromId ? { ...m, entityId: intoId, name: into.name } : m));
    }
    saveRecords(records);
    return into;
  }

  async remove(id: string): Promise<void> {
    saveEntities(loadEntities().filter((e) => e.id !== id));
    const records = loadRecords();
    for (const record of Object.values(records)) {
      record.entities = record.entities.filter((m) => m.entityId !== id);
    }
    saveRecords(records);
  }
}
