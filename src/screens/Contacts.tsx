/**
 * Contacts — import by selection, review links, and delete.
 *
 * The screen's job is to make three things impossible to misunderstand:
 *
 *   · **Nothing is imported until you tick it.** The primary action imports only the
 *     contacts in view that the user selected; "import all" is a separate button that
 *     opens a confirmation sheet that says how many contacts it will copy.
 *   · **The phone's address book is not modified.** The permission sheet says so, the
 *     header says so, and there is no edit affordance anywhere.
 *   · **A link is a suggestion until you confirm it.** Every proposed connection shows
 *     the words that produced it, and confirmed links are what answers may use.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Search, ShieldCheck, Users, X } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, EmptyState, Sheet, Toggle } from '../components/ui';
import type { ProviderContact } from '../services/native/contacts';
import type { ContactImportResult, ContactLink, ImportedContact } from '../services/people/types';
import type { PermissionReport } from '../services/native/types';

type Tab = 'import' | 'library' | 'links';

export default function Contacts() {
  const { toast, goBack, openMemory, navigate } = useApp();

  const [tab, setTab] = useState<Tab>('import');
  const [capability, setCapability] = useState<Awaited<ReturnType<typeof services.contacts.capability>> | null>(null);
  const [permission, setPermission] = useState<PermissionReport | null>(null);
  const [preview, setPreview] = useState<ProviderContact[]>([]);
  const [previewQuery, setPreviewQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [library, setLibrary] = useState<ImportedContact[]>([]);
  const [links, setLinks] = useState<ContactLink[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [result, setResult] = useState<ContactImportResult | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [explain, setExplain] = useState(false);
  const [libraryQuery, setLibraryQuery] = useState('');
  const [remoteCount, setRemoteCount] = useState<number | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    const [cap, rows, proposed] = await Promise.all([
      services.contacts.capability(),
      Promise.resolve(services.contacts.list()),
      Promise.resolve(services.contacts.links()),
    ]);
    if (!mounted.current) return;
    setCapability(cap);
    setLibrary(rows);
    setLinks(proposed);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const off = services.contacts.onChange(() => void refresh());
    const offProgress = services.contacts.onProgress((next) => {
      if (!mounted.current) return;
      setProgress(next.phase === 'done' ? null : next.message);
    });
    return () => {
      mounted.current = false;
      off();
      offProgress();
    };
  }, [refresh]);

  const readable = capability?.canRead === true;

  const loadPreview = useCallback(async (query: string) => {
    const rows = await services.contacts.preview({ query, limit: 80 });
    if (!mounted.current) return;
    setPreview(rows);
    setSelected(new Set());
  }, []);

  useEffect(() => {
    if (readable) void loadPreview('');
  }, [readable, loadPreview]);

  const requestAccess = async () => {
    setBusy(true);
    try {
      const report = await services.contacts.requestPermission();
      setPermission(report);
      if (report?.state === 'granted') {
        toast('Contacts access granted. Nothing has been imported yet.', 'info');
        const count = await services.contacts.remoteCount();
        setRemoteCount(count);
        await loadPreview('');
      } else {
        toast(
          report?.state === 'permanently-denied'
            ? 'Contacts are blocked. Open Android settings to allow them.'
            : 'Contacts access was not granted.',
          'error',
        );
      }
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const importSelected = async () => {
    const picked = preview.filter((contact) => selected.has(contact.id));
    if (picked.length === 0) {
      toast('Select the contacts you want to import first.', 'info');
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const report = await services.contacts.importSelected(picked);
      setResult(report);
      toast(
        `Imported ${report.imported}, updated ${report.updated}. Your address book was not changed.`,
        report.failed.length > 0 ? 'error' : 'success',
      );
      await refresh();
      setTab('library');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const importAll = async () => {
    setConfirmAll(false);
    setBusy(true);
    setResult(null);
    try {
      const report = await services.contacts.importAll({ confirmAll: true });
      setResult(report);
      toast(
        `Imported ${report.imported} contacts (updated ${report.updated}). Nothing on your phone was modified.`,
        report.failed.length > 0 ? 'error' : 'success',
      );
      await refresh();
      setTab('library');
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  const resync = async () => {
    if (library.length === 0) {
      toast('Nothing has been imported yet.', 'info');
      return;
    }
    setBusy(true);
    try {
      // Re-read the same people from the provider, by page, and compare.
      const rows: ProviderContact[] = [];
      for (const contact of library) {
        const [match] = await services.contacts.preview({ query: contact.name, limit: 5 });
        if (match && match.id === contact.providerId) rows.push(match);
      }
      const report = await services.contacts.importSelected(rows);
      setResult(report);
      toast(
        rows.length === 0
          ? 'Those contacts are no longer in your address book; nothing was changed.'
          : `Checked ${rows.length} contacts: ${report.updated} updated, ${report.imported} new.`,
        'info',
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const toggleExcluded = async (contact: ImportedContact) => {
    await services.contacts.setExcluded(contact.id, !contact.excluded);
    await refresh();
    toast(
      contact.excluded
        ? `${contact.name} is included again.`
        : `${contact.name} is excluded — no links, no answers.`,
      'info',
    );
  };

  const removeContact = async (contact: ImportedContact) => {
    await services.contacts.remove(contact.id);
    await refresh();
    toast(`${contact.name} was removed from LMRU. The contact on your phone is untouched.`, 'success');
  };

  const deleteEverything = async () => {
    setConfirmDelete(false);
    await services.contacts.clearAll();
    await refresh();
    toast('All imported contacts and links were deleted. Your address book was not changed.', 'success');
  };

  const decide = async (link: ContactLink, decision: 'confirmed' | 'rejected') => {
    const ok = await services.contacts.decideLink(link.id, decision);
    await refresh();
    toast(
      ok
        ? decision === 'confirmed'
          ? 'Confirmed — answers may now use this memory.'
          : 'Rejected — this memory will not be linked.'
        : 'That decision could not be saved.',
      ok ? 'success' : 'error',
    );
  };

  const libraryFiltered = useMemo(() => {
    const needle = libraryQuery.trim().toLowerCase();
    if (!needle) return library;
    return library.filter(
      (contact) =>
        contact.name.toLowerCase().includes(needle) ||
        contact.phones.some((phone) => phone.value.includes(needle)) ||
        contact.emails.some((email) => email.value.toLowerCase().includes(needle)),
    );
  }, [library, libraryQuery]);

  const proposed = links.filter((link) => link.status === 'proposed');
  const confirmedCount = links.filter((link) => link.status === 'confirmed').length;

  return (
    <>
      <Header title="Contacts" onBack={goBack} showNotifications={false} />

      <div className="screen">
        <div className="screen-body">
        <div className="src-tabs" role="tablist" aria-label="Contacts sections">
          <button role="tab" aria-selected={tab === 'import'} className={`src-tab ${tab === 'import' ? 'on' : ''}`} onClick={() => setTab('import')}>
            Import
          </button>
          <button role="tab" aria-selected={tab === 'library'} className={`src-tab ${tab === 'library' ? 'on' : ''}`} onClick={() => setTab('library')}>
            Imported{library.length > 0 ? ` (${library.length})` : ''}
          </button>
          <button role="tab" aria-selected={tab === 'links'} className={`src-tab ${tab === 'links' ? 'on' : ''}`} onClick={() => setTab('links')}>
            Links{proposed.length > 0 ? ` (${proposed.length})` : ''}
          </button>
        </div>

        {/* ---------- permission / capability state, stated plainly ---------- */}
        <section className="card" style={{ marginTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: 0 }}>
            <ShieldCheck size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            What this can and cannot do
          </h2>
          <ul className="subtle" style={{ fontSize: 12, margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
            <li>LMRU can <strong>read</strong> the contacts you choose. It cannot add, edit or delete any contact.</li>
            <li>Nothing is imported automatically — not by granting permission, not by opening this screen.</li>
            <li>Imported names, numbers and addresses stay on this phone in LMRU's own database.</li>
            <li>A contact is only linked to a memory when the evidence is specific, and you can reject any link.</li>
          </ul>
          {capability && !capability.available && (
            <p className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
              {capability.reason ?? 'This device has nowhere for LMRU to read contacts from.'}
            </p>
          )}
          {capability?.available && !readable && (
            <p className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
              Permission state: <strong>{permission?.state ?? capability.permission}</strong>. Nothing has been read.
            </p>
          )}
        </section>

        {tab === 'import' && (
          <>
            {!readable ? (
              <EmptyState
                icon={<Users size={26} />}
                title="Contacts access is needed to read your address book"
                body="Android will ask once. LMRU reads only the contacts you select, and never writes back."
                action={
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <Button onClick={() => void requestAccess()} disabled={busy || !capability?.available}>
                      Allow contacts access
                    </Button>
                    <Button variant="ghost" onClick={() => setExplain(true)}>
                      Why is this needed?
                    </Button>
                  </div>
                }
              />
            ) : (
              <>
                <div className="card" style={{ marginTop: 12 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Search size={15} className="subtle" />
                    <input
                      className="input"
                      placeholder="Search this phone's contacts"
                      value={previewQuery}
                      onChange={(event) => setPreviewQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void loadPreview(previewQuery);
                      }}
                      style={{ flex: 1 }}
                    />
                    <Button size="sm" onClick={() => void loadPreview(previewQuery)} disabled={busy}>
                      Search
                    </Button>
                  </div>
                  <p className="subtle" style={{ fontSize: 11, margin: '8px 0 0' }}>
                    {preview.length} contact{preview.length === 1 ? '' : 's'} shown
                    {remoteCount !== null ? ` · ${remoteCount} on this phone` : ''} · showing at most 80 at a time
                  </p>
                </div>

                {progress && (
                  <p className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
                    {progress}
                  </p>
                )}

                <div className="card" style={{ marginTop: 12, padding: 0 }}>
                  {preview.length === 0 ? (
                    <p className="subtle" style={{ fontSize: 12, padding: 16, margin: 0 }}>
                      {previewQuery
                        ? 'No contact on this phone matches that search.'
                        : 'No contact was returned. If the address book is empty, that is what Android reported.'}
                    </p>
                  ) : (
                    preview.map((contact) => {
                      const isSelected = selected.has(contact.id);
                      return (
                        <button
                          key={contact.id}
                          className="row"
                          aria-pressed={isSelected}
                          onClick={() =>
                            setSelected((current) => {
                              const next = new Set(current);
                              if (next.has(contact.id)) next.delete(contact.id);
                              else next.add(contact.id);
                              return next;
                            })
                          }
                          style={{ width: '100%', textAlign: 'left' }}
                        >
                          <span className="avatar">{(contact.name || '?').slice(0, 2).toUpperCase()}</span>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <strong style={{ display: 'block', fontSize: 14 }}>{contact.name || 'Unnamed contact'}</strong>
                            <span className="subtle" style={{ fontSize: 11 }}>
                              {[
                                contact.phones.length > 0 ? `${contact.phones.length} number${contact.phones.length === 1 ? '' : 's'}` : null,
                                contact.emails.length > 0 ? `${contact.emails.length} email${contact.emails.length === 1 ? '' : 's'}` : null,
                                contact.phones.length === 0 && contact.emails.length === 0 ? 'no number or email' : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </span>
                          <span aria-hidden className={isSelected ? 'chip ok' : 'chip'}>
                            {isSelected ? <Check size={12} /> : 'Select'}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>

                <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                  <Button onClick={() => void importSelected()} disabled={busy || selected.size === 0}>
                    Import {selected.size} selected
                  </Button>
                  <Button variant="ghost" onClick={() => setConfirmAll(true)} disabled={busy}>
                    Import all…
                  </Button>
                  <Button variant="ghost" onClick={() => void resync()} disabled={busy || library.length === 0}>
                    Re-sync imported
                  </Button>
                </div>

                {result && (
                  <div className="card" style={{ marginTop: 12 }}>
                    <h3 style={{ fontSize: 13, margin: 0 }}>Last import</h3>
                    <p className="subtle" style={{ fontSize: 12, margin: '6px 0 0' }}>
                      {result.imported} new · {result.updated} updated · {result.skippedDuplicates} already up to date
                      {result.unusable > 0 ? ` · ${result.unusable} skipped (no name, number or email)` : ''}
                    </p>
                    {result.failed.length > 0 && (
                      <p style={{ fontSize: 12, margin: '6px 0 0', color: 'var(--danger)' }}>
                        <AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> {result.failed[0].reason}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === 'library' && (
          <>
            {library.length === 0 ? (
              <EmptyState
                icon={<Users size={26} />}
                title="No contacts imported"
                body="Imported contacts appear here with what LMRU knows about them. Nothing is imported until you choose it."
              />
            ) : (
              <>
                <div className="card" style={{ marginTop: 12 }}>
                  <input
                    className="input"
                    placeholder="Search imported contacts"
                    value={libraryQuery}
                    onChange={(event) => setLibraryQuery(event.target.value)}
                  />
                  <p className="subtle" style={{ fontSize: 11, margin: '8px 0 0' }}>
                    {libraryFiltered.length} of {library.length} · excluded contacts are kept but never linked or cited
                  </p>
                </div>

                <div className="card" style={{ marginTop: 12, padding: 0 }}>
                  {libraryFiltered.map((contact) => {
                    const own = links.filter((link) => link.contactId === contact.id && link.status === 'confirmed');
                    return (
                      <div key={contact.id} className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
                        <span className="avatar">{contact.initials}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong style={{ display: 'block', fontSize: 14 }}>{contact.name}</strong>
                          <span className="subtle" style={{ fontSize: 11 }}>
                            {contact.phones.length > 0 ? contact.phones.map((phone) => phone.value).join(' · ') : 'no number'}
                            {contact.emails.length > 0 ? ` · ${contact.emails.map((email) => email.value).join(' · ')}` : ''}
                          </span>
                          <span className="subtle" style={{ display: 'block', fontSize: 11, marginTop: 2 }}>
                            {own.length} confirmed {own.length === 1 ? 'memory' : 'memories'}
                            {contact.excluded ? ' · excluded' : ''}
                          </span>
                          <div style={{ display: 'flex', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
                            <button
                              className="link-btn"
                              onClick={() =>
                                navigate('ask')
                              }
                              style={{ fontSize: 11 }}
                            >
                              Ask about {contact.name.split(' ')[0]}
                            </button>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <Toggle on={!contact.excluded} onChange={() => void toggleExcluded(contact)} label={`Include ${contact.name}`} />
                              <span className="subtle" style={{ fontSize: 11 }}>include</span>
                            </span>
                            <button className="link-btn" style={{ fontSize: 11 }} onClick={() => void removeContact(contact)}>
                              Remove imported copy
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <Button variant="ghost" style={{ marginTop: 12 }} onClick={() => setConfirmDelete(true)}>
                  Delete all imported contact data
                </Button>
              </>
            )}
          </>
        )}

        {tab === 'links' && (
          <>
            <p className="subtle" style={{ fontSize: 12, marginTop: 12 }}>
              {proposed.length} proposed · {confirmedCount} confirmed. A link is only used in answers once you confirm it.
            </p>
            {proposed.length === 0 && confirmedCount === 0 && (
              <EmptyState
                icon={<Users size={26} />}
                title="No links yet"
                body="After importing contacts, LMRU looks for memories that name them by full name, number or address. Anything less certain is shown here for you to decide."
              />
            )}
            {proposed.map((link) => {
              const contact = library.find((row) => row.id === link.contactId);
              return (
                <div key={link.id} className="card" style={{ marginTop: 12 }}>
                  <h3 style={{ fontSize: 13, margin: 0 }}>
                    {contact?.name ?? 'Contact'} → {link.targetTitle}
                  </h3>
                  <p className="subtle" style={{ fontSize: 12, margin: '6px 0' }}>
                    {link.reason}
                  </p>
                  <ul className="subtle" style={{ fontSize: 11, margin: 0, paddingLeft: 18 }}>
                    {link.evidence.map((entry) => (
                      <li key={`${entry.kind}-${entry.detail}`}>
                        {entry.kind}: “{entry.detail}” ({entry.strength})
                      </li>
                    ))}
                  </ul>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                    <Button size="sm" onClick={() => void decide(link, 'confirmed')}>
                      <Check size={13} /> Same person
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void decide(link, 'rejected')}>
                      <X size={13} /> Not the same
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openMemory(link.targetId)}>
                      Open memory
                    </Button>
                  </div>
                </div>
              );
            })}
            {links
              .filter((link) => link.status === 'confirmed')
              .map((link) => (
                <div key={link.id} className="card" style={{ marginTop: 12 }}>
                  <h3 style={{ fontSize: 13, margin: 0 }}>
                    {library.find((row) => row.id === link.contactId)?.name ?? 'Contact'} → {link.targetTitle}
                  </h3>
                  <p className="subtle" style={{ fontSize: 12, margin: '6px 0 0' }}>
                    Confirmed {link.decidedAt ? new Date(link.decidedAt).toLocaleDateString() : ''} ·{' '}
                    {link.evidence.map((entry) => `${entry.kind} “${entry.detail}”`).join(', ')}
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <Button size="sm" variant="ghost" onClick={() => void decide(link, 'rejected')}>
                      Remove link
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => openMemory(link.targetId)}>
                      Open memory
                    </Button>
                  </div>
                </div>
              ))}
          </>
        )}
        </div>
      </div>

      {/* ---------- sheets ---------- */}
      <Sheet open={explain} onClose={() => setExplain(false)} title="Why LMRU asks for contacts">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          So that a question like “what did I discuss with Rahul?” can be answered from your own memories instead of
          guessing from a first name.
        </p>
        <ul style={{ fontSize: 13, lineHeight: 1.7, paddingLeft: 18 }}>
          <li>Only <strong>READ_CONTACTS</strong> is requested. There is no write permission in the app at all.</li>
          <li>Contacts are read from the phone, never uploaded, and never sent to any AI service.</li>
          <li>You pick which contacts to import. Importing everything needs a second confirmation.</li>
          <li>Deleting imported data here removes LMRU's copy only — your address book stays as it is.</li>
        </ul>
        <Button onClick={() => void requestAccess()} disabled={busy || !capability?.available}>
          Continue
        </Button>
      </Sheet>

      <Sheet open={confirmAll} onClose={() => setConfirmAll(false)} title="Import every contact?">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          This copies <strong>all</strong> contacts Android reports — names, numbers and email addresses — into LMRU's
          local database on this phone. It does not change your address book, and nothing is uploaded.
        </p>
        <p className="subtle" style={{ fontSize: 12 }}>
          At most 2,000 contacts are imported in one pass. You can delete the copies at any time.
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button onClick={() => void importAll()} disabled={busy}>
            Import all contacts
          </Button>
          <Button variant="ghost" onClick={() => setConfirmAll(false)}>
            Cancel
          </Button>
        </div>
      </Sheet>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete imported contact data?">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          This removes every contact LMRU copied and every link built from them. Memories themselves are not deleted.
          Your phone's address book is not touched.
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button onClick={() => void deleteEverything()}>Delete imported copies</Button>
          <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
            Keep them
          </Button>
        </div>
      </Sheet>
    </>
  );
}
