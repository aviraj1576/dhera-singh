"use client";
// Broadcast tab: WhatsApp campaigns to opted-in contacts with approved templates.
import { useCallback, useEffect, useState } from "react";
import { MessageCircle, ShieldCheck, AlertTriangle, CheckCircle2, Webhook } from "lucide-react";
import CampaignsPanel from "./CampaignsPanel";
import TemplatesPanel from "./TemplatesPanel";
import ContactsPanel from "./ContactsPanel";
import { api, cardClass, secondaryBtn, chipClass } from "./ui";
import type { MetaTemplate } from "@/lib/whatsapp/templates";

interface Status {
  ready: boolean;
  missing: string[];
  appIdSet: boolean;
  tablesReady: boolean;
  phone?: { display_phone_number?: string; verified_name?: string; quality_rating?: string; status?: string; whatsapp_business_manager_messaging_limit?: string } | null;
  phoneError?: string | null;
  webhookSubscribed?: boolean | null;
  contacts: { optedIn: number; total: number; optedOut: number };
}

const SECTIONS = ["Campaigns", "Templates", "Contacts"] as const;
type Section = (typeof SECTIONS)[number];

const QUALITY: Record<string, string> = { GREEN: "bg-emerald-50 text-emerald-700", YELLOW: "bg-amber-50 text-amber-800", RED: "bg-red-50 text-red-700" };

function limitLabel(tier?: string): string {
  if (!tier) return "—";
  if (/UNLIMITED/i.test(tier)) return "Unlimited";
  const n = tier.match(/\d+[KM]?/i)?.[0];
  return n ? `${n.replace(/K$/i, ",000")} people / 24 h` : tier;
}

function SetupCard({ status, onSubscribed }: { status: Status; onSubscribed: () => void }) {
  const [subscribing, setSubscribing] = useState(false);
  const [error, setError] = useState("");

  if (!status.tablesReady) {
    return (
      <div className={`${cardClass} border-amber-300`}>
        <p className="text-sm"><AlertTriangle size={16} className="inline mr-2 text-amber-600" />
          The WhatsApp tables don’t exist yet. Run <code>src/sql/whatsapp-broadcast.sql</code> in the Supabase SQL editor, then reload this page.</p>
      </div>
    );
  }

  if (!status.ready) {
    return (
      <div className={`${cardClass} border-amber-300`}>
        <h3 className="text-xl font-serif mb-3"><AlertTriangle size={18} className="inline mr-2 text-amber-600" />Connect WhatsApp to start sending</h3>
        {status.phoneError && <p className="text-sm text-red-700 mb-3">Meta says: {status.phoneError}</p>}
        <ol className="text-sm text-[#555] list-decimal pl-5 flex flex-col gap-1.5">
          <li>In the Meta app (developers.facebook.com), add the <strong>WhatsApp</strong> product and connect the shop’s WhatsApp Business account and number.</li>
          <li>In Business Settings → System users, create a system user, give it the app and the WhatsApp account, and generate a permanent token with <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.</li>
          <li>In Vercel → Environment Variables, set {status.missing.length ? status.missing.map((m) => <code key={m} className="mx-1">{m}</code>) : "the variables"}{!status.appIdSet && <> and <code>META_APP_ID</code> (for template photos)</>}, then redeploy.</li>
          <li>In the Meta app → WhatsApp → Configuration, set the webhook to <code>/api/webhook</code> with your <code>WHATSAPP_VERIFY_TOKEN</code> and subscribe to <code>messages</code>.</li>
        </ol>
      </div>
    );
  }

  async function subscribe() {
    setSubscribing(true);
    setError("");
    try {
      await api("/api/whatsapp/status", { method: "POST", body: JSON.stringify({ action: "subscribe" }) });
      onSubscribed();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setSubscribing(false);
    }
  }

  const p = status.phone ?? {};
  return (
    <div className={cardClass}>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <div className="flex items-center gap-3">
          <CheckCircle2 className="text-emerald-600" size={22} />
          <div>
            <div className="text-[#1A1A1A] font-medium">{p.verified_name ?? "WhatsApp connected"}</div>
            <div className="text-sm text-[#8A8A8A] font-mono">{p.display_phone_number}</div>
          </div>
        </div>
        <div className="text-sm"><span className="text-[#8A8A8A]">Quality </span><span className={`${chipClass} ${QUALITY[p.quality_rating ?? ""] ?? "bg-gray-100 text-gray-600"}`}>{p.quality_rating ?? "unknown"}</span></div>
        <div className="text-sm"><span className="text-[#8A8A8A]">Daily limit </span>{limitLabel(p.whatsapp_business_manager_messaging_limit)}</div>
        <div className="text-sm"><span className="text-[#8A8A8A]">Contacts </span><strong>{status.contacts.optedIn}</strong> opted in of {status.contacts.total}{status.contacts.optedOut ? `, ${status.contacts.optedOut} opted out` : ""}</div>
        <div className="text-sm flex items-center gap-2">
          <Webhook size={14} className="text-[#8A8A8A]" />
          {status.webhookSubscribed === false ? (
            <button className={secondaryBtn} onClick={subscribe} disabled={subscribing}>{subscribing ? "Subscribing…" : "Subscribe to delivery updates"}</button>
          ) : (
            <span className="text-[#8A8A8A]">{status.webhookSubscribed ? "Delivery updates on" : "Delivery updates: unknown"}</span>
          )}
        </div>
      </div>
      {error && <p className="text-sm text-red-700 mt-3">{error}</p>}
      {p.quality_rating === "RED" && <p className="text-sm text-red-700 mt-3">Quality is low: customers are blocking or reporting messages. Pause marketing campaigns and only message people who asked to hear from you.</p>}
    </div>
  );
}

export default function BroadcastTab() {
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState("");
  const [section, setSection] = useState<Section>("Campaigns");
  const [useTemplate, setUseTemplate] = useState<MetaTemplate | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    api<Status>("/api/whatsapp/status")
      .then((s) => { if (!cancelled) { setStatus(s); setStatusError(""); } })
      .catch((e) => { if (!cancelled) setStatusError(e.message); });
    api<{ tags: string[] }>("/api/whatsapp/contacts?page=0")
      .then((d) => { if (!cancelled) setTags(d.tags); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [version]);

  // Contacts can be imported before WhatsApp is connected; Templates and Campaigns say what's missing
  const usable = Boolean(status?.tablesReady);

  return (
    <div className="max-w-6xl mx-auto py-4 animate-in">
      <div className="mb-12 text-center">
        <div className="inline-flex items-center justify-center gap-3 mb-6">
          <span className="h-[1px] w-16 bg-gradient-to-r from-transparent to-[#D4AF37]/80" />
          <span className="text-[#CFA052] font-semibold text-xs uppercase tracking-[0.3em]">WhatsApp</span>
          <span className="h-[1px] w-16 bg-gradient-to-l from-transparent to-[#D4AF37]/80" />
        </div>
        <h2 className="text-4xl md:text-5xl font-serif text-[#1A1A1A] tracking-wide mb-6">Broadcast</h2>
        <p className="text-[#8A8A8A] font-light text-base md:text-lg max-w-2xl mx-auto leading-relaxed">
          Send new designs, offers and updates to customers on WhatsApp, personalised with their name, with photos and buttons.
        </p>
      </div>

      <div className="mb-8">
        {statusError && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{statusError}</p>}
        {!status && !statusError && <p className="text-sm text-[#8A8A8A] text-center">Checking the WhatsApp connection…</p>}
        {status && <SetupCard status={status} onSubscribed={bump} />}
      </div>

      <p className="text-xs text-[#8A8A8A] mb-8 flex items-start gap-2">
        <ShieldCheck size={14} className="shrink-0 mt-0.5 text-[#CFA052]" />
        Campaigns go only to contacts who agreed to receive WhatsApp messages. Anyone who replies STOP or taps “Stop promotions” is opted out automatically. Meta charges per marketing message and limits how many people the number can reach per day.
      </p>

      {usable && (
        <>
          <div className="flex justify-center mb-10">
            <nav className="flex items-center bg-[#F8F7F5] p-1.5 rounded-full border border-[#EADDCD]/60 shadow-inner">
              {SECTIONS.map((s) => (
                <button key={s} onClick={() => setSection(s)}
                  className={`px-6 py-2.5 text-xs uppercase tracking-[0.15em] rounded-full transition-all ${section === s ? "text-white font-medium bg-[#2A2A2A]" : "text-[#8A8A8A] hover:text-[#2A2A2A]"}`}>
                  {s === "Campaigns" && <MessageCircle size={12} className="inline mr-1.5 -mt-0.5" />}{s}
                </button>
              ))}
            </nav>
          </div>

          {section === "Campaigns" && <CampaignsPanel key={useTemplate?.id ?? "none"} initialTemplate={useTemplate} tags={tags} onSent={bump} />}
          {section === "Templates" && <TemplatesPanel onUseTemplate={(t) => { setUseTemplate(t); setSection("Campaigns"); }} />}
          {section === "Contacts" && <ContactsPanel onChanged={bump} />}
        </>
      )}
    </div>
  );
}
