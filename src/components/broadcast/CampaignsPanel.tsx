"use client";
// Campaigns: compose (approved template → personalise → audience → test → send) and track delivery.
import { useEffect, useMemo, useRef, useState } from "react";
import { Send, FlaskConical, Upload, Users, RefreshCw, X, Play, Square, AlertTriangle, CheckCheck, Eye, MessageCircleReply, CircleX } from "lucide-react";
import WhatsAppPreview from "./WhatsAppPreview";
import { api, uploadImage, inputClass, labelClass, cardClass, primaryBtn, secondaryBtn, dangerBtn, chipClass, formatDate, pct } from "./ui";
import { templateShape, checkMapping, type MetaTemplate, type ParamSource } from "@/lib/whatsapp/templates";

interface Stats { total: number; pending: number; sent: number; delivered: number; read: number; failed: number; replied: number }
interface Broadcast {
  id: string; name: string; template_name: string; template_language: string; template_category: string | null;
  audience: { tags?: string[] }; status: string; last_error: string | null;
  created_at: string; started_at: string | null; completed_at: string | null; stats: Stats | null;
}
interface Recipient { id: string; phone_e164: string; name: string | null; status: string; error_code: number | null; error_message: string | null; sent_at: string | null; delivered_at: string | null; read_at: string | null; replied_at: string | null }
interface Detail { broadcast: Broadcast & { template_components: MetaTemplate["components"] }; stats: Stats | null; recipients: Recipient[]; failureReasons: { code: number; count: number; meaning: string }[] }

const STATUS_CHIP: Record<string, string> = {
  queued: "bg-gray-100 text-gray-700", sending: "bg-amber-50 text-amber-800", completed: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-gray-100 text-gray-500", failed: "bg-red-50 text-red-700",
};

const defaultSource = (p: string): ParamSource =>
  p === "customer_name" || p === "name" || p === "first_name" ? { source: p === "first_name" ? "contact_first_name" : "contact_name", fallback: "ji" } : { source: "static", value: "" };

function StatTile({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: number; sub?: string }) {
  return (
    <div className="rounded-2xl border border-[#EADDCD] bg-white px-4 py-3">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest text-[#8A8A8A] font-bold">{icon}{label}</div>
      <div className="text-2xl font-serif text-[#1A1A1A] mt-1">{value.toLocaleString("en-IN")}</div>
      {sub && <div className="text-xs text-[#8A8A8A]">{sub}</div>}
    </div>
  );
}

function CampaignDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("");
  const [tick, setTick] = useState(0);
  const lastProgress = useRef<{ sent: number; at: number }>({ sent: -1, at: 0 });
  const resumedAt = useRef(0);

  useEffect(() => {
    let cancelled = false;
    api<Detail>(`/api/whatsapp/broadcasts/${id}${filter ? `?status=${filter}` : ""}`)
      .then((r) => {
        if (cancelled) return;
        setD(r);
        setError("");
        // A long campaign outlives one server run (5 min): if sending stalls, start the next run
        const s = r.stats;
        if (r.broadcast.status === "sending" && s && s.pending > 0) {
          if (s.sent + s.failed !== lastProgress.current.sent) lastProgress.current = { sent: s.sent + s.failed, at: Date.now() };
          else if (Date.now() - lastProgress.current.at > 45_000 && Date.now() - resumedAt.current > 60_000) {
            resumedAt.current = Date.now();
            api(`/api/whatsapp/broadcasts/${id}`, { method: "POST", body: JSON.stringify({ action: "resume" }) }).catch(() => {});
          }
        }
      })
      .catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [id, filter, tick]);

  const live = d && ["queued", "sending"].includes(d.broadcast.status);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setTick((n) => n + 1), 4000);
    return () => clearInterval(t);
  }, [live]);

  async function act(action: "resume" | "cancel") {
    if (action === "cancel" && !window.confirm("Stop this campaign? Messages already sent can't be recalled.")) return;
    try {
      await api(`/api/whatsapp/broadcasts/${id}`, { method: "POST", body: JSON.stringify({ action }) });
      setTick((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  }

  const s = d?.stats;
  return (
    <div className="fixed inset-0 z-[60] bg-black/30 backdrop-blur-sm flex justify-end" onClick={onClose}>
      <div className="w-full max-w-3xl h-full overflow-y-auto bg-[#FCFDFD] p-6 md:p-10 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h3 className="text-3xl font-serif text-[#1A1A1A]">{d?.broadcast.name ?? "Campaign"}</h3>
            {d && <p className="text-sm text-[#8A8A8A] mt-1 font-mono">{d.broadcast.template_name} · {d.broadcast.template_language} · {formatDate(d.broadcast.created_at)}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="text-[#8A8A8A] hover:text-[#2A2A2A]"><X size={22} /></button>
        </div>
        {error && <p role="alert" className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{error}</p>}
        {!d && !error && <p className="text-sm text-[#8A8A8A]">Loading…</p>}
        {d && (
          <>
            <div className="flex flex-wrap items-center gap-3 mb-6">
              <span className={`${chipClass} ${STATUS_CHIP[d.broadcast.status] ?? ""}`}>{d.broadcast.status}</span>
              {s && s.pending > 0 && ["sending", "queued", "failed"].includes(d.broadcast.status) && (
                <button className={secondaryBtn} onClick={() => act("resume")}><Play size={14} /> Resume sending</button>
              )}
              {["sending", "queued", "failed"].includes(d.broadcast.status) && s && s.pending > 0 && (
                <button className={dangerBtn} onClick={() => act("cancel")}><Square size={14} /> Stop</button>
              )}
            </div>
            {d.broadcast.last_error && (
              <p className="mb-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3"><AlertTriangle size={14} className="inline mr-1" /> Stopped: {d.broadcast.last_error}</p>
            )}
            {s && (
              <>
                <div className="h-2 rounded-full bg-[#F3EEE6] overflow-hidden mb-6">
                  <div className="h-full bg-[#CFA052] transition-all" style={{ width: `${pct(s.total - s.pending, s.total)}%` }} />
                </div>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-8">
                  <StatTile icon={<Send size={12} />} label="Sent" value={s.sent} sub={`of ${s.total}`} />
                  <StatTile icon={<CheckCheck size={12} />} label="Delivered" value={s.delivered} sub={`${pct(s.delivered, s.sent)}%`} />
                  <StatTile icon={<Eye size={12} />} label="Read" value={s.read} sub={`${pct(s.read, s.delivered)}%`} />
                  <StatTile icon={<MessageCircleReply size={12} />} label="Replied" value={s.replied} sub={`${pct(s.replied, s.delivered)}%`} />
                  <StatTile icon={<CircleX size={12} />} label="Failed" value={s.failed} />
                </div>
              </>
            )}
            {d.failureReasons.length > 0 && (
              <div className="mb-8 rounded-2xl border border-[#EADDCD] bg-white p-5">
                <span className={labelClass}>Why messages failed</span>
                <ul className="text-sm flex flex-col gap-1.5">
                  {d.failureReasons.map((f) => (
                    <li key={f.code}><strong>{f.count}</strong> × {f.meaning} <span className="text-xs text-[#8A8A8A]">({f.code})</span></li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap gap-2 mb-3">
              {[["", "All"], ["read", "Read"], ["delivered", "Delivered"], ["sent", "Sent"], ["replied", "Replied"], ["failed", "Failed"], ["queued", "Waiting"]].map(([v, l]) => (
                <button key={v} onClick={() => setFilter(v)} className={`px-3 py-1.5 rounded-full text-xs border ${filter === v ? "bg-[#2A2A2A] text-white border-[#2A2A2A]" : "bg-white text-[#8A8A8A] border-[#EADDCD]"}`}>{l}</button>
              ))}
            </div>
            <div className="overflow-x-auto rounded-2xl border border-[#EADDCD] bg-white">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[10px] uppercase tracking-widest text-[#8A8A8A] border-b border-[#EADDCD]">
                    <th className="p-3">Contact</th><th className="p-3">Status</th><th className="p-3">Sent</th><th className="p-3">Read</th><th className="p-3">Replied</th>
                  </tr>
                </thead>
                <tbody>
                  {d.recipients.map((r) => (
                    <tr key={r.id} className="border-b border-[#F3EEE6]">
                      <td className="p-3"><div>{r.name ?? "—"}</div><div className="font-mono text-xs text-[#8A8A8A]">{r.phone_e164}</div></td>
                      <td className="p-3">{r.status}{r.status === "failed" && r.error_message && <div className="text-xs text-red-700 max-w-[240px]">{r.error_message}</div>}</td>
                      <td className="p-3 text-xs text-[#8A8A8A]">{formatDate(r.sent_at)}</td>
                      <td className="p-3 text-xs text-[#8A8A8A]">{formatDate(r.read_at)}</td>
                      <td className="p-3 text-xs text-[#8A8A8A]">{formatDate(r.replied_at)}</td>
                    </tr>
                  ))}
                  {d.recipients.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-[#8A8A8A]">Nobody here.</td></tr>}
                </tbody>
              </table>
              {d.recipients.length === 500 && <p className="p-3 text-xs text-[#8A8A8A]">Showing the first 500.</p>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function CampaignsPanel({ initialTemplate, tags, onSent }: { initialTemplate: MetaTemplate | null; tags: string[]; onSent?: () => void }) {
  const [templates, setTemplates] = useState<MetaTemplate[]>([]);
  const [templatesError, setTemplatesError] = useState("");
  const [templateId, setTemplateId] = useState(initialTemplate?.id ?? "");
  const [name, setName] = useState("");
  const [mapping, setMapping] = useState<Record<string, ParamSource>>({});
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [chosenTags, setChosenTags] = useState<string[]>([]);
  const [audienceCount, setAudienceCount] = useState<number | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testName, setTestName] = useState("Rahul");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<Broadcast[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ templates: MetaTemplate[] }>("/api/whatsapp/templates")
      .then((d) => { if (!cancelled) setTemplates(d.templates.filter((t) => t.status === "APPROVED")); })
      .catch((e) => { if (!cancelled) setTemplatesError(e.message); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{ broadcasts: Broadcast[] }>("/api/whatsapp/broadcasts")
      .then((d) => { if (!cancelled) setHistory(d.broadcasts); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [historyVersion]);

  // Keep the list fresh while something is sending
  const anyLive = history.some((b) => ["queued", "sending"].includes(b.status));
  useEffect(() => {
    if (!anyLive) return;
    const t = setInterval(() => setHistoryVersion((v) => v + 1), 6000);
    return () => clearInterval(t);
  }, [anyLive]);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      api<{ count: number }>(`/api/whatsapp/broadcasts?count=1&tags=${encodeURIComponent(chosenTags.join(","))}`)
        .then((d) => { if (!cancelled) setAudienceCount(d.count); })
        .catch(() => { if (!cancelled) setAudienceCount(null); });
    }, 200);
    return () => { cancelled = true; clearTimeout(t); };
  }, [chosenTags, historyVersion]);

  const template = templates.find((t) => t.id === templateId) ?? null;
  const shape = useMemo(() => (template ? templateShape(template) : null), [template]);

  function chooseTemplate(id: string) {
    setTemplateId(id);
    setMediaId(null);
    setImagePreview(null);
    setError("");
    const t = templates.find((x) => x.id === id);
    if (!t) return setMapping({});
    const sh = templateShape(t);
    const next: Record<string, ParamSource> = {};
    for (const p of [...sh.headerParams, ...sh.bodyParams]) next[p] = defaultSource(p);
    for (const b of sh.dynamicUrlButtons) next[`button_${b.index}`] = { source: "static", value: "" };
    setMapping(next);
    if (!name) setName(`${t.name.replace(/_/g, " ")} — ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short" })}`);
  }

  // Template chosen from the Templates tab ("Use"), once the list has loaded
  const appliedInitial = useRef(false);
  useEffect(() => {
    if (appliedInitial.current || !initialTemplate || !templates.length) return;
    appliedInitial.current = true;
    const t = setTimeout(() => chooseTemplate(initialTemplate.id), 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when templates arrive
  }, [templates, initialTemplate]);

  const previewValues = useMemo(() => {
    const v: Record<string, string> = {};
    for (const [k, m] of Object.entries(mapping)) {
      v[k] = m.source === "static" ? m.value : m.source === "contact_first_name" ? (testName.split(" ")[0] || m.fallback) : (testName || m.fallback);
    }
    return v;
  }, [mapping, testName]);

  const problem = shape ? checkMapping(shape, mapping, mediaId) : "Choose an approved template.";

  async function onImage(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const preview = URL.createObjectURL(file);
      const r = await uploadImage(file, "send");
      setMediaId(r.mediaId ?? null);
      setImagePreview(preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setError(""); setNotice("");
    setBusy(true);
    try {
      await api("/api/whatsapp/broadcasts", { method: "POST", body: JSON.stringify({ mode: "test", templateId, mapping, headerMediaId: mediaId, testPhone, testName }) });
      setNotice(`Test sent to ${testPhone}. Check that phone's WhatsApp.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Test failed");
    } finally {
      setBusy(false);
    }
  }

  async function sendCampaign() {
    if (!template || !audienceCount) return;
    const isMarketing = template.category === "MARKETING";
    if (!window.confirm(`Send “${template.name}” to ${audienceCount} opted-in contacts now?${isMarketing ? "\n\nMeta charges for each marketing message delivered." : ""}\n\nThis can't be undone.`)) return;
    setError(""); setNotice("");
    setBusy(true);
    try {
      const r = await api<{ id: string; total: number }>("/api/whatsapp/broadcasts", {
        method: "POST",
        body: JSON.stringify({ mode: "send", name, templateId, mapping, headerMediaId: mediaId, tags: chosenTags }),
      });
      setNotice(`Sending to ${r.total} contacts…`);
      setHistoryVersion((v) => v + 1);
      setOpenId(r.id);
      onSent?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the campaign");
    } finally {
      setBusy(false);
    }
  }

  const header = template?.components.find((c) => c.type === "HEADER");
  const body = template?.components.find((c) => c.type === "BODY")?.text ?? "";
  const footer = template?.components.find((c) => c.type === "FOOTER")?.text ?? "";
  const buttons = (template?.components.find((c) => c.type === "BUTTONS")?.buttons ?? []).map((b) => ({ type: b.type, text: b.text }));

  return (
    <div className="flex flex-col gap-10">
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 items-start">
        <div className={cardClass}>
          <h3 className="text-2xl font-serif text-[#1A1A1A] mb-6">New campaign</h3>
          {templatesError && <p role="alert" className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{templatesError}</p>}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-6">
            <div>
              <label className={labelClass} htmlFor="c-template">1. Approved template</label>
              <select id="c-template" className={inputClass} value={templateId} onChange={(e) => chooseTemplate(e.target.value)}>
                <option value="">Choose…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language}, {t.category.toLowerCase()})</option>)}
              </select>
              {!templatesError && templates.length === 0 && <p className="text-xs text-[#8A8A8A] mt-2">No approved templates yet — create one in Templates.</p>}
            </div>
            <div>
              <label className={labelClass} htmlFor="c-name">Campaign name (internal)</label>
              <input id="c-name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Diwali offer — VIP" />
            </div>
          </div>

          {shape && (
            <>
              {shape.headerFormat === "IMAGE" && (
                <div className="mb-6">
                  <span className={labelClass}>2. Photo</span>
                  <label className={`${secondaryBtn} cursor-pointer`}>
                    <Upload size={14} /> {mediaId ? "Change photo" : "Upload photo"}
                    <input type="file" accept="image/jpeg,image/png" className="hidden" disabled={busy} onChange={(e) => onImage(e.target.files?.[0])} />
                  </label>
                </div>
              )}

              {Object.keys(mapping).length > 0 && (
                <div className="mb-6 rounded-2xl bg-[#FDFBF7] border border-[#EADDCD] p-4">
                  <span className={labelClass}>{shape.headerFormat === "IMAGE" ? "3" : "2"}. Personalise</span>
                  <div className="flex flex-col gap-3">
                    {Object.entries(mapping).map(([key, m]) => {
                      const isButton = key.startsWith("button_");
                      const label = isButton ? `Link ending for “${shape.dynamicUrlButtons.find((b) => `button_${b.index}` === key)?.text}”` : `{{${key}}}`;
                      return (
                        <div key={key} className="grid grid-cols-1 md:grid-cols-[150px_200px_1fr] gap-2 items-center">
                          <span className="text-xs font-mono text-[#8A6A1F]">{label}</span>
                          <select className={`${inputClass} !py-2`} value={m.source} disabled={isButton} aria-label={`Source for ${key}`}
                            onChange={(e) => {
                              const src = e.target.value as ParamSource["source"];
                              setMapping({ ...mapping, [key]: src === "static" ? { source: "static", value: "" } : { source: src, fallback: "ji" } });
                            }}>
                            <option value="contact_name">Contact’s name</option>
                            <option value="contact_first_name">Contact’s first name</option>
                            <option value="static">Same text for everyone</option>
                          </select>
                          {m.source === "static" ? (
                            <input className={`${inputClass} !py-2`} value={m.value} placeholder="Text" onChange={(e) => setMapping({ ...mapping, [key]: { source: "static", value: e.target.value } })} />
                          ) : (
                            <input className={`${inputClass} !py-2`} value={m.fallback} placeholder="If no name, use…" aria-label={`Fallback for ${key}`}
                              onChange={(e) => setMapping({ ...mapping, [key]: { source: m.source, fallback: e.target.value } })} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-xs text-[#8A8A8A] mt-3">Names come from your contact list; when someone has messaged the shop, their WhatsApp name is used if the list has none.</p>
                </div>
              )}

              <div className="mb-6">
                <span className={labelClass}><Users size={12} className="inline mr-1" /> Audience</span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setChosenTags([])}
                    className={`px-3 py-1.5 rounded-full text-xs border ${chosenTags.length === 0 ? "bg-[#2A2A2A] text-white border-[#2A2A2A]" : "bg-white text-[#8A8A8A] border-[#EADDCD]"}`}>All opted-in</button>
                  {tags.map((t) => (
                    <button key={t} type="button" onClick={() => setChosenTags(chosenTags.includes(t) ? chosenTags.filter((x) => x !== t) : [...chosenTags, t])}
                      className={`px-3 py-1.5 rounded-full text-xs border ${chosenTags.includes(t) ? "bg-[#CFA052] text-white border-[#CFA052]" : "bg-white text-[#8A8A8A] border-[#EADDCD]"}`}>{t}</button>
                  ))}
                </div>
                <p className="text-sm mt-3"><strong>{audienceCount ?? "…"}</strong> opted-in contacts{chosenTags.length ? ` with any of: ${chosenTags.join(", ")}` : ""}. People who opted out are always skipped.</p>
              </div>

              <div className="mb-6 rounded-2xl border border-[#EADDCD] p-4">
                <span className={labelClass}><FlaskConical size={12} className="inline mr-1" /> Send a test first</span>
                <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2">
                  <input className={`${inputClass} !py-2`} value={testPhone} onChange={(e) => setTestPhone(e.target.value)} placeholder="Your WhatsApp number" inputMode="tel" />
                  <input className={`${inputClass} !py-2`} value={testName} onChange={(e) => setTestName(e.target.value)} placeholder="Name to use" />
                  <button className={secondaryBtn} onClick={sendTest} disabled={busy || !!problem || !testPhone.trim()}>Send test</button>
                </div>
              </div>
            </>
          )}

          {error && <p role="alert" className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{error}</p>}
          {notice && <p className="mb-4 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">{notice}</p>}
          {template && problem && <p className="mb-4 text-xs text-[#8A8A8A]">{problem}</p>}

          <button className={primaryBtn} onClick={sendCampaign} disabled={busy || !!problem || !audienceCount || !name.trim()}>
            <Send size={14} /> {busy ? "Working…" : `Send to ${audienceCount ?? 0} contacts`}
          </button>
        </div>

        <div className="lg:sticky lg:top-40">
          <span className={labelClass}>Preview</span>
          <WhatsAppPreview
            headerFormat={header?.format ?? "NONE"}
            headerText={header?.text}
            headerImageUrl={imagePreview}
            body={body || "Choose a template to see the message."}
            footer={footer}
            buttons={buttons}
            values={previewValues}
          />
        </div>
      </div>

      {/* History */}
      <div>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-2xl font-serif text-[#1A1A1A]">Sent campaigns</h3>
          <button className={secondaryBtn} onClick={() => setHistoryVersion((v) => v + 1)}><RefreshCw size={14} /> Refresh</button>
        </div>
        {history.length === 0 && <div className={`${cardClass} text-center text-[#8A8A8A]`}>No campaigns yet.</div>}
        <div className="flex flex-col gap-3">
          {history.map((b) => {
            const s = b.stats;
            return (
              <button key={b.id} onClick={() => setOpenId(b.id)} className="text-left bg-white rounded-2xl border border-[#EADDCD] p-5 hover:border-[#CFA052] transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[#1A1A1A] font-medium">{b.name}</div>
                    <div className="text-xs text-[#8A8A8A] font-mono">{b.template_name} · {formatDate(b.created_at)}{b.audience?.tags?.length ? ` · ${b.audience.tags.join(", ")}` : ""}</div>
                  </div>
                  <span className={`${chipClass} ${STATUS_CHIP[b.status] ?? ""}`}>{b.status}</span>
                </div>
                {s && (
                  <>
                    <div className="h-1.5 rounded-full bg-[#F3EEE6] overflow-hidden mt-3">
                      <div className="h-full bg-[#CFA052]" style={{ width: `${pct(s.total - s.pending, s.total)}%` }} />
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-1 mt-2 text-xs text-[#8A8A8A]">
                      <span>{s.sent}/{s.total} sent</span>
                      <span>{pct(s.delivered, s.sent)}% delivered</span>
                      <span>{pct(s.read, s.delivered)}% read</span>
                      <span>{s.replied} replied</span>
                      {s.failed > 0 && <span className="text-red-700">{s.failed} failed</span>}
                    </div>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {openId && <CampaignDetail id={openId} onClose={() => { setOpenId(null); setHistoryVersion((v) => v + 1); }} />}
    </div>
  );
}
