"use client";
// WhatsApp templates: list (with Meta's approval status) and a builder with live preview.
import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, Trash2, Bold, Italic, UserRound, Braces, Reply, ExternalLink, Phone, X, Upload, Send, FileText } from "lucide-react";
import WhatsAppPreview from "./WhatsAppPreview";
import { api, uploadImage, inputClass, labelClass, cardClass, primaryBtn, secondaryBtn, dangerBtn, chipClass } from "./ui";
import {
  TEMPLATE_LANGUAGES, LIMITS, extractParams, slugifyTemplateName, validateTemplateDraft, orderButtons,
  type MetaTemplate, type TemplateDraft, type ButtonDraft, type TemplateCategory,
} from "@/lib/whatsapp/templates";

const STATUS_STYLE: Record<string, string> = {
  APPROVED: "bg-emerald-50 text-emerald-700 border border-emerald-200",
  PENDING: "bg-amber-50 text-amber-800 border border-amber-200",
  IN_APPEAL: "bg-amber-50 text-amber-800 border border-amber-200",
  REJECTED: "bg-red-50 text-red-700 border border-red-200",
  PAUSED: "bg-orange-50 text-orange-700 border border-orange-200",
  DISABLED: "bg-gray-100 text-gray-600 border border-gray-200",
};

type HeaderKind = "NONE" | "TEXT" | "IMAGE";

interface BuilderState {
  displayName: string;
  name: string;
  nameEdited: boolean;
  category: TemplateCategory;
  language: string;
  headerKind: HeaderKind;
  headerText: string;
  imageHandle: string;
  imagePreview: string | null;
  body: string;
  footer: string;
  buttons: ButtonDraft[];
  examples: Record<string, string>;
}

const EMPTY: BuilderState = {
  displayName: "", name: "", nameEdited: false, category: "MARKETING", language: "en",
  headerKind: "NONE", headerText: "", imageHandle: "", imagePreview: null,
  body: "", footer: "Reply STOP to stop offers", buttons: [], examples: { customer_name: "Rahul" },
};

const PRESETS: { label: string; state: Partial<BuilderState> }[] = [
  {
    label: "New collection (photo)",
    state: {
      displayName: "New collection", headerKind: "IMAGE",
      body: "Sat Shri Akal {{customer_name}} ji 🙏\n\nOur *new bridal collection* has just arrived at Dhera Singh Jewellers — handcrafted 22K gold and polki sets.\n\nVisit us at Adalat Bazaar, Patiala, or reply to this message for prices.",
      buttons: [{ type: "QUICK_REPLY", text: "Send me prices" }, { type: "QUICK_REPLY", text: "Stop promotions" }],
    },
  },
  {
    label: "Festive offer",
    state: {
      displayName: "Festive offer", headerKind: "TEXT", headerText: "✨ Festive offer",
      body: "Hello {{customer_name}} ji,\n\nThis festive season enjoy *{{offer}}* on making charges at Dhera Singh Jewellers. Offer valid till {{last_date}}.\n\nWe would love to see you at the shop.",
      examples: { customer_name: "Rahul", offer: "20% off", last_date: "15 November" },
      buttons: [{ type: "PHONE_NUMBER", text: "Call the shop", phone_number: "+919876297973" }, { type: "QUICK_REPLY", text: "Stop promotions" }],
    },
  },
  {
    label: "Order ready (utility)",
    state: {
      displayName: "Order ready", category: "UTILITY", headerKind: "NONE", footer: "",
      body: "Hello {{customer_name}} ji, your order {{order_number}} is ready for pickup at Dhera Singh Jewellers, Adalat Bazaar, Patiala. Shop hours: 11 AM to 8 PM.",
      examples: { customer_name: "Rahul", order_number: "DSJ-1042" },
      buttons: [],
    },
  },
];

function toDraft(s: BuilderState): TemplateDraft {
  return {
    name: s.name,
    language: s.language,
    category: s.category,
    header: s.headerKind === "TEXT" ? { format: "TEXT", text: s.headerText } : s.headerKind === "IMAGE" ? { format: "IMAGE", handle: s.imageHandle } : { format: "NONE" },
    body: s.body,
    footer: s.footer,
    buttons: s.buttons,
    examples: s.examples,
  };
}

/** The approval status of a template as Meta reports it, with the reason when rejected. */
function StatusBadge({ t }: { t: MetaTemplate }) {
  const label = t.status === "IN_APPEAL" ? "Appeal requested" : t.status.charAt(0) + t.status.slice(1).toLowerCase();
  return <span className={`${chipClass} ${STATUS_STYLE[t.status] ?? "bg-gray-100 text-gray-600"}`}>{label}</span>;
}

export default function TemplatesPanel({ onUseTemplate }: { onUseTemplate: (t: MetaTemplate) => void }) {
  const [templates, setTemplates] = useState<MetaTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [building, setBuilding] = useState(false);
  const [s, setS] = useState<BuilderState>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  const reload = () => {
    setLoading(true);
    api<{ templates: MetaTemplate[] }>("/api/whatsapp/templates")
      .then((d) => { setTemplates(d.templates); setListError(""); })
      .catch((e) => setListError(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    let cancelled = false;
    api<{ templates: MetaTemplate[] }>("/api/whatsapp/templates")
      .then((d) => { if (!cancelled) setTemplates(d.templates); })
      .catch((e) => { if (!cancelled) setListError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const params = useMemo(
    () => [...new Set([...(s.headerKind === "TEXT" ? extractParams(s.headerText) : []), ...extractParams(s.body)])],
    [s.headerKind, s.headerText, s.body]
  );
  const validation = validateTemplateDraft(toDraft(s));
  const update = (patch: Partial<BuilderState>) => setS((prev) => ({ ...prev, ...patch }));

  function setDisplayName(v: string) {
    update({ displayName: v, ...(s.nameEdited ? {} : { name: slugifyTemplateName(v) }) });
  }

  /** Insert text at the cursor in the body, or wrap the selection (for *bold* / _italic_). */
  function insertIntoBody(before: string, after = "") {
    const el = bodyRef.current;
    const start = el?.selectionStart ?? s.body.length;
    const end = el?.selectionEnd ?? s.body.length;
    const next = s.body.slice(0, start) + before + s.body.slice(start, end) + after + s.body.slice(end);
    update({ body: next.slice(0, LIMITS.body) });
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + before.length + (end - start) + after.length;
      el?.setSelectionRange(pos, pos);
    });
  }

  function addVariable() {
    const raw = window.prompt("Variable name (e.g. offer, last_date):", "");
    const name = slugifyTemplateName(raw ?? "");
    if (!name) return;
    const safe = /^[a-z]/.test(name) ? name : `v_${name}`;
    insertIntoBody(`{{${safe}}}`);
  }

  function addButton(type: ButtonDraft["type"]) {
    if (s.buttons.length >= LIMITS.buttons) return;
    const b: ButtonDraft = type === "QUICK_REPLY" ? { type, text: "" } : type === "URL" ? { type, text: "Visit website", url: "https://" } : { type, text: "Call the shop", phone_number: "+91" };
    update({ buttons: orderButtons([...s.buttons, b]) });
  }

  function setButton(i: number, patch: Partial<ButtonDraft>) {
    update({ buttons: s.buttons.map((b, idx) => (idx === i ? ({ ...b, ...patch } as ButtonDraft) : b)) });
  }

  async function onImage(file: File | undefined) {
    if (!file) return;
    setFormError("");
    setBusy(true);
    try {
      const preview = URL.createObjectURL(file);
      const { handle } = await uploadImage(file, "template");
      update({ imageHandle: handle ?? "", imagePreview: preview });
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setFormError("");
    setNotice("");
    const draft = toDraft(s);
    const check = validateTemplateDraft(draft);
    if (!check.ok) return setFormError(check.error);
    setBusy(true);
    try {
      const res = await api<{ template: { status: string } }>("/api/whatsapp/templates", { method: "POST", body: JSON.stringify(draft) });
      setNotice(`“${s.name}” sent to Meta for review (${res.template.status.toLowerCase()}). Approval usually takes a few minutes, sometimes up to 24 hours.`);
      setS(EMPTY);
      setBuilding(false);
      reload();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : "Could not submit");
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: MetaTemplate) {
    if (!window.confirm(`Delete the template “${t.name}” (${t.language}) from WhatsApp? This can't be undone, and the name can't be reused for 30 days.`)) return;
    try {
      await api(`/api/whatsapp/templates?name=${encodeURIComponent(t.name)}&id=${encodeURIComponent(t.id)}`, { method: "DELETE" });
      reload();
    } catch (e) {
      setListError(e instanceof Error ? e.message : "Delete failed");
    }
  }

  const bodyOf = (t: MetaTemplate) => t.components.find((c) => c.type === "BODY")?.text ?? "";

  if (building) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8 items-start">
        <div className={cardClass}>
          <div className="flex items-center justify-between mb-6">
            <h3 className="text-2xl font-serif text-[#1A1A1A]">New template</h3>
            <button onClick={() => { setBuilding(false); setFormError(""); }} className="text-[#8A8A8A] hover:text-[#2A2A2A]" aria-label="Close"><X size={20} /></button>
          </div>

          <div className="mb-6">
            <span className={labelClass}>Start from a sample</span>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => (
                <button key={p.label} type="button" className={secondaryBtn}
                  onClick={() => setS({ ...EMPTY, ...p.state, name: slugifyTemplateName(p.state.displayName ?? ""), examples: { ...EMPTY.examples, ...(p.state.examples ?? {}) } })}>
                  <FileText size={14} /> {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5 mb-5">
            <div>
              <label className={labelClass} htmlFor="tpl-display">Template name</label>
              <input id="tpl-display" className={inputClass} value={s.displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Diwali offer 2026" />
              <input aria-label="Name sent to Meta" className={`${inputClass} mt-2 font-mono text-sm`} value={s.name}
                onChange={(e) => update({ name: slugifyTemplateName(e.target.value), nameEdited: true })} placeholder="diwali_offer_2026" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="tpl-cat">Category</label>
                <select id="tpl-cat" className={inputClass} value={s.category} onChange={(e) => update({ category: e.target.value as TemplateCategory })}>
                  <option value="MARKETING">Marketing</option>
                  <option value="UTILITY">Utility</option>
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="tpl-lang">Language</label>
                <select id="tpl-lang" className={inputClass} value={s.language} onChange={(e) => update({ language: e.target.value })}>
                  {TEMPLATE_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </div>
              <p className="col-span-2 text-xs text-[#8A8A8A] leading-relaxed">
                Marketing: offers, new designs, festive wishes. Utility: updates about an order or repair the customer asked for. Meta re-classifies wrongly labelled templates.
              </p>
            </div>
          </div>

          {/* Header */}
          <div className="mb-5">
            <span className={labelClass}>Header (optional)</span>
            <div className="flex gap-2 mb-3">
              {(["NONE", "TEXT", "IMAGE"] as HeaderKind[]).map((k) => (
                <button key={k} type="button" onClick={() => update({ headerKind: k })}
                  className={`px-4 py-2 rounded-full text-xs uppercase tracking-wider border transition-colors ${s.headerKind === k ? "bg-[#2A2A2A] text-white border-[#2A2A2A]" : "bg-white text-[#8A8A8A] border-[#EADDCD] hover:text-[#2A2A2A]"}`}>
                  {k === "NONE" ? "None" : k === "TEXT" ? "Text" : "Photo"}
                </button>
              ))}
            </div>
            {s.headerKind === "TEXT" && (
              <input className={inputClass} maxLength={LIMITS.headerText} value={s.headerText} onChange={(e) => update({ headerText: e.target.value })} placeholder="e.g. ✨ New arrivals" />
            )}
            {s.headerKind === "IMAGE" && (
              <label className={`${secondaryBtn} cursor-pointer`}>
                <Upload size={14} /> {s.imageHandle ? "Change sample photo" : "Upload sample photo"}
                <input type="file" accept="image/jpeg,image/png" className="hidden" disabled={busy} onChange={(e) => onImage(e.target.files?.[0])} />
              </label>
            )}
            {s.headerKind === "IMAGE" && (
              <p className="text-xs text-[#8A8A8A] mt-2">Meta reviews this sample. Each campaign can send a different photo.</p>
            )}
          </div>

          {/* Body */}
          <div className="mb-5">
            <div className="flex items-center justify-between mb-2">
              <label className="text-[10px] uppercase tracking-widest text-[#8A8A8A] font-bold" htmlFor="tpl-body">Message</label>
              <span className="text-[11px] text-[#8A8A8A]">{[...s.body].length}/{LIMITS.body}</span>
            </div>
            <div className="flex flex-wrap gap-2 mb-2">
              <button type="button" className={secondaryBtn} onClick={() => insertIntoBody("*", "*")} title="Bold"><Bold size={14} /></button>
              <button type="button" className={secondaryBtn} onClick={() => insertIntoBody("_", "_")} title="Italic"><Italic size={14} /></button>
              <button type="button" className={secondaryBtn} onClick={() => insertIntoBody("{{customer_name}}")}><UserRound size={14} /> Customer name</button>
              <button type="button" className={secondaryBtn} onClick={addVariable}><Braces size={14} /> Variable</button>
            </div>
            <textarea id="tpl-body" ref={bodyRef} rows={7} className={`${inputClass} resize-y`} value={s.body}
              maxLength={LIMITS.body} onChange={(e) => update({ body: e.target.value })}
              placeholder={"Sat Shri Akal {{customer_name}} ji 🙏\n\nOur new collection has arrived…"} />
          </div>

          {params.length > 0 && (
            <div className="mb-5 rounded-2xl bg-[#FDFBF7] border border-[#EADDCD] p-4">
              <span className={labelClass}>Example values (Meta reviews these)</span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {params.map((p) => (
                  <div key={p}>
                    <span className="text-xs font-mono text-[#8A6A1F]">{`{{${p}}}`}</span>
                    <input className={`${inputClass} mt-1`} value={s.examples[p] ?? ""} onChange={(e) => update({ examples: { ...s.examples, [p]: e.target.value } })}
                      placeholder={p === "customer_name" ? "Rahul" : "example"} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mb-5">
            <label className={labelClass} htmlFor="tpl-footer">Footer (optional)</label>
            <input id="tpl-footer" className={inputClass} maxLength={LIMITS.footer} value={s.footer} onChange={(e) => update({ footer: e.target.value })} placeholder="Reply STOP to stop offers" />
          </div>

          {/* Buttons */}
          <div className="mb-6">
            <span className={labelClass}>Buttons (optional, up to 10)</span>
            <div className="flex flex-col gap-3 mb-3">
              {s.buttons.map((b, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2 rounded-xl border border-[#EADDCD] p-3">
                  <span className="text-[#CFA052]">{b.type === "QUICK_REPLY" ? <Reply size={16} /> : b.type === "URL" ? <ExternalLink size={16} /> : <Phone size={16} />}</span>
                  <input className={`${inputClass} flex-1 min-w-[140px] !py-2`} maxLength={LIMITS.buttonText} value={b.text} placeholder="Button label"
                    onChange={(e) => setButton(i, { text: e.target.value })} />
                  {b.type === "URL" && (
                    <input className={`${inputClass} flex-[2] min-w-[200px] !py-2`} value={b.url} placeholder="https://…" onChange={(e) => setButton(i, { url: e.target.value } as Partial<ButtonDraft>)} />
                  )}
                  {b.type === "PHONE_NUMBER" && (
                    <input className={`${inputClass} flex-1 min-w-[160px] !py-2`} value={b.phone_number} placeholder="+91 98762 97973" onChange={(e) => setButton(i, { phone_number: e.target.value } as Partial<ButtonDraft>)} />
                  )}
                  <button type="button" onClick={() => update({ buttons: s.buttons.filter((_, idx) => idx !== i) })} className="text-[#8A8A8A] hover:text-red-600" aria-label="Remove button"><X size={16} /></button>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={secondaryBtn} onClick={() => addButton("QUICK_REPLY")} disabled={s.buttons.length >= LIMITS.buttons}><Reply size={14} /> Quick reply</button>
              <button type="button" className={secondaryBtn} onClick={() => addButton("URL")} disabled={s.buttons.filter((b) => b.type === "URL").length >= LIMITS.urlButtons}><ExternalLink size={14} /> Website</button>
              <button type="button" className={secondaryBtn} onClick={() => addButton("PHONE_NUMBER")} disabled={s.buttons.some((b) => b.type === "PHONE_NUMBER")}><Phone size={14} /> Call</button>
            </div>
            <p className="text-xs text-[#8A8A8A] mt-2">A “Stop promotions” quick reply unsubscribes the customer automatically.</p>
          </div>

          {formError && <p role="alert" className="mb-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{formError}</p>}
          {!formError && !validation.ok && s.body && <p className="mb-4 text-xs text-[#8A8A8A]">{validation.error}</p>}

          <button className={primaryBtn} onClick={submit} disabled={busy || !validation.ok}>
            <Send size={14} /> {busy ? "Working…" : "Submit to Meta for approval"}
          </button>
        </div>

        <div className="lg:sticky lg:top-40">
          <span className={labelClass}>Preview</span>
          <WhatsAppPreview
            headerFormat={s.headerKind}
            headerText={s.headerText}
            headerImageUrl={s.imagePreview}
            body={s.body}
            footer={s.footer}
            buttons={orderButtons(s.buttons)}
            values={s.examples}
          />
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <p className="text-sm text-[#8A8A8A] max-w-2xl">
          Templates are saved on WhatsApp and must be approved by Meta before you can send them. Only approved templates appear in campaigns.
        </p>
        <div className="flex gap-2">
          <button className={secondaryBtn} onClick={reload} disabled={loading}><RefreshCw size={14} /> Refresh</button>
          <button className={primaryBtn} onClick={() => { setBuilding(true); setNotice(""); }}><Plus size={14} /> New template</button>
        </div>
      </div>

      {notice && <p className="mb-6 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">{notice}</p>}
      {listError && <p role="alert" className="mb-6 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{listError}</p>}
      {loading && <p className="text-sm text-[#8A8A8A]">Loading templates…</p>}
      {!loading && !listError && templates.length === 0 && (
        <div className={`${cardClass} text-center text-[#8A8A8A]`}>No templates yet. Create one to start sending campaigns.</div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {templates.map((t) => (
          <div key={t.id} className="bg-white rounded-2xl border border-[#EADDCD] p-5 flex flex-col">
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="font-mono text-sm text-[#1A1A1A] break-all">{t.name}</div>
              <StatusBadge t={t} />
            </div>
            <div className="flex gap-2 mb-3">
              <span className={`${chipClass} bg-[#F8F7F5] text-[#8A8A8A]`}>{t.category.toLowerCase()}</span>
              <span className={`${chipClass} bg-[#F8F7F5] text-[#8A8A8A]`}>{t.language}</span>
              {t.components.find((c) => c.type === "HEADER")?.format === "IMAGE" && <span className={`${chipClass} bg-[#F8F7F5] text-[#8A8A8A]`}>photo</span>}
            </div>
            <p className="text-sm text-[#555] whitespace-pre-wrap line-clamp-5 flex-1">{bodyOf(t)}</p>
            {t.status === "REJECTED" && t.rejected_reason && t.rejected_reason !== "NONE" && (
              <p className="mt-2 text-xs text-red-700">Rejected: {t.rejected_reason.replace(/_/g, " ").toLowerCase()}</p>
            )}
            <div className="flex gap-2 mt-4">
              {t.status === "APPROVED" && <button className={secondaryBtn} onClick={() => onUseTemplate(t)}><Send size={14} /> Use</button>}
              <button className={dangerBtn} onClick={() => remove(t)} aria-label={`Delete ${t.name}`}><Trash2 size={14} /></button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
