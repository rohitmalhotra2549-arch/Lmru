/**
 * Unified search (v1.3).
 *
 * One field, every record type the app actually holds: memories, people,
 * projects, documents, events & dates, reminders and tasks — grouped, with the
 * reason each row matched, and every row opening its own record.
 *
 * Honest by construction:
 *   · a group with no matches is not rendered;
 *   · "no results" says what was searched, not just that nothing was found;
 *   · the footer states what search is (literal matching) and what it is not
 *     (semantic, model-based);
 *   · people and projects open the memories that mention them, which is where
 *     those names actually live — there is no fake profile screen.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays,
  CheckSquare,
  Search as SearchIcon,
  FileText,
  FolderKanban,
  Loader2,
  StickyNote,
  User,
  X,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { EmptyState } from '../components/ui';
import type { SearchResponse, SearchResult } from '../types';

const ICON: Record<SearchResult['kind'], React.ReactNode> = {
  memory: <StickyNote size={15} color="var(--violet)" />,
  person: <User size={15} color="var(--blue)" />,
  project: <FolderKanban size={15} color="var(--green)" />,
  document: <FileText size={15} color="var(--amber)" />,
  event: <CalendarDays size={15} color="var(--amber)" />,
  reminder: <CalendarDays size={15} color="var(--blue)" />,
  task: <CheckSquare size={15} color="var(--green)" />,
};

const SUGGESTIONS = ['project', 'invoice', 'meeting', 'birthday'];

export default function SearchScreen() {
  const { goBack, openMemory, openReminder, openTasks, openMemories } = useApp();
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const runId = useRef(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const run = useCallback(async (value: string) => {
    const trimmed = value.trim();
    if (trimmed.length < 2) {
      setResponse(null);
      setBusy(false);
      return;
    }
    const id = runId.current + 1;
    runId.current = id;
    setBusy(true);
    const next = await services.globalSearch.search(trimmed, { limitPerGroup: 4 });
    // Ignore a slower answer for an older query.
    if (runId.current !== id) return;
    setResponse(next);
    setBusy(false);
    void services.search.recordSearch(trimmed);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => void run(query), 180);
    return () => clearTimeout(timer);
  }, [query, run]);

  const open = useCallback(
    (result: SearchResult) => {
      switch (result.kind) {
        case 'reminder':
          openReminder(result.id);
          break;
        case 'task':
          openTasks();
          break;
        case 'person':
        case 'project':
          // The names live in memories; open the library filtered to them.
          openMemories({ query: result.title });
          break;
        case 'memory':
        case 'document':
        case 'event':
        default:
          openMemory(result.id);
          break;
      }
    },
    [openMemory, openReminder, openTasks, openMemories],
  );

  const groups = response?.groups ?? [];
  const total = response?.total ?? 0;

  const footnote = useMemo(() => {
    if (!response) return null;
    if (total === 0) {
      return (
        <p className="search-foot">
          Nothing on this device matches “{response.query}”. Search covers your memories, documents,
          events, people, projects, reminders and tasks — records you have not saved cannot be found.
        </p>
      );
    }
    return (
      <p className="search-foot">
        {total} result{total === 1 ? '' : 's'} · {response.tookMs} ms · literal word matching over
        records on this device. This is not semantic search, and no AI provider is involved.
      </p>
    );
  }, [response, total]);

  return (
    <div className="screen search-screen">
      <Header title="Search" onBack={goBack} showNotifications={false} />

      <div className="screen-body">
        <div className="lib-search" style={{ marginTop: 4 }}>
          <SearchIcon size={17} color="var(--text-faint)" />
          <input
            ref={inputRef}
            className="lib-search-input"
            placeholder="Search memories, people, projects, reminders…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search everything"
            data-testid="global-search-input"
          />
          {query && (
            <button className="lib-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </div>

        {query.trim().length < 2 && (
          <>
            <p className="section-title">Try</p>
            <div className="chip-row">
              {SUGGESTIONS.map((term) => (
                <button key={term} className="chip" onClick={() => setQuery(term)}>
                  {term}
                </button>
              ))}
            </div>
            <div className="search-scope">
              <p className="section-title" style={{ marginTop: 18 }}>
                What search covers
              </p>
              <ul className="search-scope-list">
                <li>Memories and notes you saved</li>
                <li>People and projects detected in your records</li>
                <li>Documents, photos and links saved as records</li>
                <li>Events and important dates</li>
                <li>Reminders and tasks</li>
              </ul>
              <p className="subtle" style={{ fontSize: 12, lineHeight: 1.55 }}>
                Search runs on this device, over the records that exist here. It does not query the
                internet, does not use a language model, and cannot return something you never saved.
              </p>
            </div>
          </>
        )}

        {busy && query.trim().length >= 2 && (
          <p className="search-status" aria-live="polite">
            <Loader2 size={14} className="spin" /> Searching…
          </p>
        )}

        {groups.map((group) => {
          const isOpen = expanded[group.kind];
          const visible = isOpen ? group.results : group.results.slice(0, 4);
          return (
            <section key={group.kind} className="search-group" data-group={group.kind}>
              <div className="section-head">
                <span className="section-title" style={{ margin: 0 }}>
                  {group.label}
                </span>
                <span className="section-count">{group.total}</span>
              </div>
              <div className="list">
                {visible.map((result) => (
                  <button
                    key={`${result.kind}_${result.id}`}
                    className="list-item search-result"
                    onClick={() => open(result)}
                    data-result-kind={result.kind}
                  >
                    <span className="search-icon">{ICON[result.kind]}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span className="li-label">{result.title}</span>
                      <span className="search-sub">{result.subtitle}</span>
                      <span className="search-reason">{result.reason}</span>
                    </span>
                    {result.badge && <span className="badge badge-muted">{result.badge}</span>}
                  </button>
                ))}
              </div>
              {group.total > 4 && (
                <button
                  className="search-more"
                  onClick={() => setExpanded((prev) => ({ ...prev, [group.kind]: !prev[group.kind] }))}
                >
                  {expanded[group.kind]
                    ? 'Show fewer'
                    : `Show all ${group.total} in ${group.label.toLowerCase()}`}
                </button>
              )}
            </section>
          );
        })}

        {response && total === 0 && (
          <EmptyState
            icon={<SearchIcon size={26} color="var(--text-faint)" />}
            title="No matches"
            body="Nothing in your records matches that. Try a shorter word, or the name of the thing you saved."
          />
        )}

        {footnote}

        {groups.length > 0 && (
          <p className="subtle" style={{ fontSize: 11, paddingLeft: 2 }}>
            Every result opens the record it came from. Nothing is summarised and nothing is
            generated.
          </p>
        )}
      </div>
    </div>
  );
}
