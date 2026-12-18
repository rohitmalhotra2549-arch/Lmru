# The Memories Library

Everything worth remembering, organised into one searchable library. This
document describes what the Memories experience does today, how it is built,
and what is deliberately not implemented yet.

---

## 1. Screen map

| Screen | Route | Purpose |
| --- | --- | --- |
| **My Memories** | `memories` (tab) | Library home: hero, search, category shelves, recently added, results (grid / list / timeline), filters, sort |
| **Category view** | `memory-category` | One category with its own search, sort, layout and empty state |
| **Memory detail** | `memory-detail` | Read a memory, edit it, star it, see connections, set a reminder, delete it |
| **Add memory** | `add-memory` | Capture chooser (7 types) → composer for the chosen type |

---

## 2. Categories (12)

Photos & Screenshots · Documents & PDFs · Videos · Audio & Voice Notes ·
Notes & Text · Google Activity · Purchases & Receipts · Travel & Bookings ·
People & Contacts · Important Dates · Work & Projects · Other Memories.

Each category has an icon, accent colour, description, count, dedicated view,
search, sort, layout toggle and its own empty state — all defined once in
`src/lib/categories.tsx`, so adding a shelf later touches no screen.

**Google Activity** renders “**Connection not configured.**” plus an
explanation, and stays empty. No search history, saved places or other Google
activity is ever fabricated. The category has no “Add a memory” CTA, because it
cannot accept manual records — only a real connection can fill it.

---

## 3. Memory model

```ts
Memory {
  id, title, content,
  type:     'note' | 'photo' | 'voice' | 'link' | 'event',   // how it was captured
  category: MemoryCategory,                                  // where it lives
  tags: string[],
  isImportant: boolean,        // the star (falls back to legacy isFavorite)
  memoryDate?: string,         // when the thing itself happened
  createdAt, updatedAt,        // when it was saved / last edited
  url?: string,                // saved link
  fileName?, fileType?, fileSize?,
  imageUrl?,                   // downscaled photo data URI
  transcript?,                 // voice-note text
  importantDate?, importantDateLabel?,
  location?, documentName?, documentUrl?,
  isDemo: boolean              // always labelled DEMO in the UI
}
```

`categoryOf()` and `sourceOf()` derive missing values for records written
before these fields existed, so old local data keeps working without a
destructive migration. Source type is derived from what was actually stored:
typed note · saved link · file reference · photo · voice transcript ·
important date.

---

## 4. What each card shows

Title · description (2 lines) · category · memory date · date added (detail
view) · source type · tags · important star · DEMO badge when applicable.
Tapping opens the detail view.

Three presentations share the same view-model helpers — grid tile, list row and
compact “recently added” card — so a card can never disagree with the detail
screen about category, source or dates.

---

## 5. Search

Local, case-insensitive, partial matching across **titles, descriptions, tags,
category names, saved links, file names, transcripts, locations and date
labels**. Multi-word queries must match every word (“electric bill”), so
narrowing behaves as expected.

- Recent searches (last 8, clearable) are stored locally and re-run on tap.
- Clear button inside the field; empty state with “Clear search / Clear filters”.
- The screen states plainly: *“Local keyword search over the memories on this
  device — not AI or semantic search.”*

The Ask screen reuses the same matcher (reduced to significant words for
natural questions), so Ask and the library never disagree.

---

## 6. Filters, sorting, layouts

Filters (bottom sheet, live): category (multi) · source type (multi) · date
range (today / this week / this month / this year / older) · important only ·
with attachments. Active filters appear as removable pills; “Clear filters”
resets them.

Sorting: recently added · oldest first · important first · A–Z · memory date.

Layouts: **grid** (2 columns, thumbnail or category watermark), **list** (rich
rows), **timeline** (grouped Today / Yesterday / This week / Earlier this month
/ Previous months / Older). The layout choice persists across sessions.

---

## 7. Connected memories

The detail view shows a “Connected to this memory” block **only when
relationships exist in local data**:

- linked reminders (`reminder.memoryId`), and
- related memories derived from a shared tag, the same saved link, or the same
  file name.

Each relation states why it is shown (“Shared tag: travel”). Nothing is
inferred from coincidence, and the section is absent when there is nothing to
show.

---

## 8. Adding memories

| Option | Status |
| --- | --- |
| Write a note | ✅ works — title, details, category, tags, memory date, star |
| Add text information | ✅ works — same composer, defaults to the “Other” shelf |
| Add an important date | ✅ works — date + label (deadline, renewal, warranty…) |
| Save a link | ✅ works — URL validated/normalised, opens as a real anchor, searchable |
| Add a document | ✅ system file picker; stores name, type, size as a reference (the file is not uploaded) |
| Add a photo | ✅ system image picker; downscaled to ≤900px JPEG and stored on this device, shown as a thumbnail |
| Record a voice note | ⚠️ labelled placeholder — microphone capture needs the native phase; the typed transcript is saved and searchable |

Video capture is not offered (no video picker in this build); the Videos shelf
explains that and still accepts a note describing the clip.

---

## 9. Data layer and persistence

- Screens talk only to `ServiceRegistry`; `src/services/local/*` is the swap
  point for Supabase.
- `LocalMemoryService` implements list/get/create/update/remove over
  `localStorage` (`lmru.local.memories`), normalising older records on read.
- User records persist across refresh and are never labelled DEMO.
- Demo data is opt-in only (Settings → Sample data, or the empty-state button),
  is flagged `isDemo: true`, and “Remove DEMO data” deletes only those rows.
- No hardcoded personal memories ship with the app: a new account starts empty.

---

## 10. Known limitations

1. **No real sync** — everything is per-browser local storage; Supabase is not
   connected.
2. **No semantic/AI search** — keyword matching only, labelled as such.
3. **No audio or video capture** — microphone/camera need the native phase;
   voice notes store a transcript.
4. **Documents are references** — name, type and size are stored; the file
   itself is not copied or uploaded.
5. **Photos are compressed thumbnails** in local storage (JPEG ≤900px) to stay
   within the browser quota; a large library will eventually hit that quota,
   which the storage helper handles silently.
6. **No bulk actions, folders or sharing** — single-record edit/delete only.
7. **Google Activity, and any other connected source, is not configured.**
