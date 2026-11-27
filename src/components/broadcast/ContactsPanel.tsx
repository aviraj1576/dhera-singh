"use client";
// WhatsApp contacts: import a list (CSV / pasted), add one, copy Instagram leads, manage opt-in and tags.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Upload, UserPlus, Search, Tag, Trash2, CheckCircle2, XCircle, AtSign, ChevronLeft, ChevronRight } from "lucide-react";
import { api, inputClass, labelClass, cardClass, primaryBtn, secondaryBtn, dangerBtn, chipClass, formatDate } from "./ui";
import { parseContactList } from "@/lib/whatsapp/contacts-import";

interface Contact {
  id: string;
  phone_e164: string;
  name: string | null;
  wa_profile_name: string | null;
  tags: string[];
  opted_in: boolean;
  opt_in_source: string | null;
  opted_out_at: string | null;
  source: string;
  last_inbound_at: string | null;
  created_at: string;
}

interface ListResponse {
  contacts: Contact[];
  total: number;
  page: number;
  pageSize: number;
  tags: string[];
}

const FILTERS = [
  { value: "all", label: "All" },
  { value: "opted_in", label: "Opted in" },
  { value: "not_opted_in", label: "Not opted in" },
  { value: "opted_out", label: "Opted out" },
];

function OptBadge({ c }: { c: Contact }) {
  if (c.opted_out_at) return <span className={`${chipClass} bg-red-50 text-red-700`} title={`Opted out ${formatDate(c.opted_out_at)}`}>Opted out</span>;
  if (c.opted_in) return <span className={`${chipClass} bg-emerald-50 text-emerald-700`} title={c.opt_in_source ?? ""}>Opted in</span>;
  return <span className={`${chipClass} bg-gray-100 text-gray-600`}>Not opted in</span>;
}

export default function ContactsPanel({ onChanged }: { onChanged?: () => void }) {
  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [version, setVersion] = useState(0);

  // Import
  const [importText, setImportText] = useState("");
  const [importTags, setImportTags] = useState("");
  const [importOptIn, setImportOptIn] = useState(false);
  const [importSource, setImportSource] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState("");

  // Add one
  const [oneName, setOneName] = useState("");
  const [onePhone, setOnePhone] = useState("");
  const [oneOptIn, setOneOptIn] = useState(false);

  const query = useMemo(() => new URLSearchParams({ search, filter, tag, page: String(page) }).toString(), [search, filter, tag, page]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      api<ListResponse>(`/api/whatsapp/contacts?${query}`)
        .then((d) => { if (!cancelled) { setData(d); setError(""); } })
        .catch((e) => { if (!cancelled) setError(e.message); });
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [query, version]);

  const refresh = useCallback(() => {
    setSelected(new Set());
    setVersion((v) => v + 1);
    onChanged?.();
  }, [onChanged]);

  const preview = useMemo(() => (importText.trim() ? parseContactList(importText) : null), [importText]);

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2_000_000) return setError("That file is larger than 2 MB. Split it into smaller files.");
    setImportText(await file.text());
    setImportResult("");
  }

  async function doImport() {
    if (!preview?.contacts.length) return;
    if (importOptIn && !importSource.trim()) return setError("Say how these people agreed to receive WhatsApp messages (e.g. “Shop register, Nov 2026”).");
    setImporting(true);
    setError("");
    try {
      const r = await api<{ added: number; updated: number; invalid: number; duplicates: number }>("/api/whatsapp/contacts", {
        method: "POST",
        body: JSON.stringify({ action: "import", text: importText, tags: importTags, optedIn: importOptIn, optInSource: importSource }),
      });
      setImportResult(`${r.added} added, ${r.updated} already existed (updated)${r.invalid ? `, ${r.invalid} lines skipped` : ""}.`);
      setImportText("");
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImporting(false);
    }
  }

  async function addOne(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await api("/api/whatsapp/contacts", {
        method: "POST",
        body: JSON.stringify({ action: "add", name: oneName, phone: onePhone, tags: importTags, optedIn: oneOptIn, optInSource: oneOptIn ? "Added by staff (customer agreed)" : null }),
      });
      setOneName("");
      setOnePhone("");
      setOneOptIn(false);
      refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add");
    }
  }

  async function importLeads() {
    setError("");
    try {
      const r = await api<{ added: number; updated: number }>("/api/whatsapp/contacts", { method: "POST", body: JSON.stringify({ action: "import_leads" }) });
      setImportResult(`Instagram leads: ${r.added} added, ${r.updated} already existed. They are not opted in — they only agreed to a call about their enquiry.`);
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not import leads");
    }
  }

  async function bulk(body: Record<string, unknown>, method: "PATCH" | "DELETE" = "PATCH") {
    if (!selected.size) return;
    setError("");
    try {
      await api("/api/whatsapp/contacts", { method, body: JSON.stringify({ ids: [...selected], ...body }) });
      refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Update failed");
    }
  }

  function markOptedIn() {
    const source = window.prompt(`Confirm these ${selected.size} people agreed to receive WhatsApp messages from the shop. How did they agree?`, "Told staff in person");
    if (source?.trim()) bulk({ optedIn: true, optInSource: source.trim() });
  }

  const contacts = data?.contacts ?? [];
  const allOnPage = contacts.length > 0 && contacts.every((c) => selected.has(c.id));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="flex flex-col gap-8">
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-8 items-start">
        {/* Import */}
        <div className={cardClass}>
          <div className="flex items-center gap-3 mb-4">
            <Upload className="text-[#CFA052] w-5 h-5" strokeWidth={1.5} />
            <h3 className="text-2xl font-serif text-[#1A1A1A]">Import contacts</h3>
          </div>
          <p className="text-sm text-[#8A8A8A] mb-4">
            Upload a CSV from Excel or Google Sheets with <strong>name</strong> and <strong>phone</strong> columns, or paste one contact per line (“Rahul Sharma, 98765 43210”). Indian numbers can be written without +91.
          </p>
          <div className="flex flex-wrap gap-2 mb-3">
            <label className={`${secondaryBtn} cursor-pointer`}>
              <Upload size={14} /> Choose CSV file
              <input type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
            </label>
            <button type="button" className={secondaryBtn} onClick={importLeads}><AtSign size={14} /> Copy Instagram leads with a phone</button>
          </div>
          <textarea rows={6} className={`${inputClass} font-mono text-sm`} value={importText} onChange={(e) => { setImportText(e.target.value); setImportResult(""); }}
            placeholder={"name,phone\nRahul Sharma,98765 43210\nSimran Kaur,+91 99887 76655"} />

          {preview && (
            <div className="mt-3 text-sm rounded-xl bg-[#FDFBF7] border border-[#EADDCD] px-4 py-3">
              <strong>{preview.contacts.length}</strong> valid numbers
              {preview.duplicates > 0 && <>, {preview.duplicates} duplicates merged</>}
              {preview.invalid.length > 0 && <>, <span className="text-red-700">{preview.invalid.length} lines without a valid number</span> (e.g. “{preview.invalid[0].text}”)</>}
              {preview.contacts.length > 0 && (
                <div className="mt-2 text-xs text-[#8A8A8A]">
                  {preview.contacts.slice(0, 3).map((c) => `${c.name ?? "(no name)"} ${c.phone_e164}`).join(" · ")}{preview.contacts.length > 3 ? " …" : ""}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
            <div>
              <label className={labelClass} htmlFor="imp-tags">Tags (comma separated)</label>
              <input id="imp-tags" className={inputClass} value={importTags} onChange={(e) => setImportTags(e.target.value)} placeholder="vip, diwali-2026" />
            </div>
            <div>
              <label className={labelClass} htmlFor="imp-source">How did they agree?</label>
              <input id="imp-source" className={inputClass} value={importSource} onChange={(e) => setImportSource(e.target.value)} placeholder="Shop register, Nov 2026" disabled={!importOptIn} />
            </div>
          </div>
          <label className="flex items-start gap-3 mt-4 text-sm text-[#2A2A2A] cursor-pointer">
            <input type="checkbox" className="mt-1 accent-[#CFA052]" checked={importOptIn} onChange={(e) => setImportOptIn(e.target.checked)} />
            <span>These people agreed to receive WhatsApp messages (offers, new designs) from Dhera Singh Jewellers. <span className="text-[#8A8A8A]">Only opted-in contacts receive campaigns. Messaging people who didn’t agree gets the number reported and blocked by WhatsApp.</span></span>
          </label>

          {importResult && <p className="mt-4 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">{importResult}</p>}
          <button className={`${primaryBtn} mt-5`} onClick={doImport} disabled={importing || !preview?.contacts.length}>
            {importing ? "Importing…" : `Import ${preview?.contacts.length ?? 0} contacts`}
          </button>
        </div>

        {/* Add one */}
        <form onSubmit={addOne} className={cardClass}>
          <div className="flex items-center gap-3 mb-4">
            <UserPlus className="text-[#CFA052] w-5 h-5" strokeWidth={1.5} />
            <h3 className="text-2xl font-serif text-[#1A1A1A]">Add one</h3>
          </div>
          <label className={labelClass} htmlFor="one-name">Name</label>
          <input id="one-name" className={`${inputClass} mb-4`} value={oneName} onChange={(e) => setOneName(e.target.value)} placeholder="Simran Kaur" />
          <label className={labelClass} htmlFor="one-phone">WhatsApp number</label>
          <input id="one-phone" className={`${inputClass} mb-4`} value={onePhone} onChange={(e) => setOnePhone(e.target.value)} placeholder="98765 43210" required inputMode="tel" />
          <label className="flex items-start gap-3 mb-5 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1 accent-[#CFA052]" checked={oneOptIn} onChange={(e) => setOneOptIn(e.target.checked)} />
            <span>They agreed to receive WhatsApp messages from the shop</span>
          </label>
          <button className={primaryBtn} type="submit" disabled={!onePhone.trim()}>Add contact</button>
        </form>
      </div>

      {/* List */}
      <div className={cardClass}>
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={16} className="absolute left-4 top-1/2 -translate-y-1/2 text-[#C9C9C9]" />
            <input className={`${inputClass} pl-10`} value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} placeholder="Search name or number" />
          </div>
          <select className={`${inputClass} !w-auto`} value={filter} onChange={(e) => { setFilter(e.target.value); setPage(0); }} aria-label="Opt-in filter">
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <select className={`${inputClass} !w-auto`} value={tag} onChange={(e) => { setTag(e.target.value); setPage(0); }} aria-label="Tag filter">
            <option value="">All tags</option>
            {(data?.tags ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <span className="text-sm text-[#8A8A8A]">{data?.total ?? 0} contacts</span>
        </div>

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 mb-4 rounded-xl bg-[#FDFBF7] border border-[#EADDCD] px-4 py-3">
            <span className="text-sm mr-2">{selected.size} selected</span>
            <button className={secondaryBtn} onClick={markOptedIn}><CheckCircle2 size={14} /> Mark opted in</button>
            <button className={secondaryBtn} onClick={() => bulk({ optedIn: false })}><XCircle size={14} /> Mark not opted in</button>
            <button className={secondaryBtn} onClick={() => { const t = window.prompt("Add tag:"); if (t?.trim()) bulk({ addTags: t }); }}><Tag size={14} /> Add tag</button>
            <button className={secondaryBtn} onClick={() => { const t = window.prompt("Remove tag:"); if (t?.trim()) bulk({ removeTags: t }); }}><Tag size={14} /> Remove tag</button>
            <button className={dangerBtn} onClick={() => { if (window.confirm(`Delete ${selected.size} contacts?`)) bulk({}, "DELETE"); }}><Trash2 size={14} /> Delete</button>
          </div>
        )}

        {error && <p role="alert" className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{error}</p>}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-widest text-[#8A8A8A] border-b border-[#EADDCD]">
                <th className="py-3 pr-3 w-8">
                  <input type="checkbox" className="accent-[#CFA052]" checked={allOnPage} aria-label="Select all on this page"
                    onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...contacts.map((c) => c.id)]) : new Set([...selected].filter((id) => !contacts.some((c) => c.id === id))))} />
                </th>
                <th className="py-3 pr-3">Name</th>
                <th className="py-3 pr-3">Number</th>
                <th className="py-3 pr-3">Tags</th>
                <th className="py-3 pr-3">Status</th>
                <th className="py-3 pr-3">Source</th>
                <th className="py-3">Last message</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.id} className="border-b border-[#F3EEE6] hover:bg-[#FDFBF7]">
                  <td className="py-3 pr-3">
                    <input type="checkbox" className="accent-[#CFA052]" checked={selected.has(c.id)} aria-label={`Select ${c.name ?? c.phone_e164}`}
                      onChange={(e) => { const next = new Set(selected); if (e.target.checked) next.add(c.id); else next.delete(c.id); setSelected(next); }} />
                  </td>
                  <td className="py-3 pr-3">
                    <div className="text-[#1A1A1A]">{c.name ?? <span className="text-[#C9C9C9]">No name</span>}</div>
                    {c.wa_profile_name && c.wa_profile_name !== c.name && <div className="text-xs text-[#8A8A8A]">WhatsApp: {c.wa_profile_name}</div>}
                  </td>
                  <td className="py-3 pr-3 font-mono text-xs">{c.phone_e164}</td>
                  <td className="py-3 pr-3">
                    <div className="flex flex-wrap gap-1">{c.tags.map((t) => <span key={t} className={`${chipClass} bg-[#F8F7F5] text-[#8A8A8A]`}>{t}</span>)}</div>
                  </td>
                  <td className="py-3 pr-3"><OptBadge c={c} /></td>
                  <td className="py-3 pr-3 text-xs text-[#8A8A8A]">{c.source.replace(/_/g, " ")}</td>
                  <td className="py-3 text-xs text-[#8A8A8A]">{formatDate(c.last_inbound_at)}</td>
                </tr>
              ))}
              {data && contacts.length === 0 && (
                <tr><td colSpan={7} className="py-10 text-center text-[#8A8A8A]">No contacts here yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="flex items-center justify-end gap-3 mt-4 text-sm">
            <button className={secondaryBtn} onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} aria-label="Previous page"><ChevronLeft size={14} /></button>
            <span>Page {page + 1} of {pages}</span>
            <button className={secondaryBtn} onClick={() => setPage((p) => Math.min(pages - 1, p + 1))} disabled={page >= pages - 1} aria-label="Next page"><ChevronRight size={14} /></button>
          </div>
        )}
      </div>
    </div>
  );
}
