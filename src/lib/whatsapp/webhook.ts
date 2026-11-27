// src/lib/whatsapp/webhook.ts
// WhatsApp webhook events (object "whatsapp_business_account", field "messages"):
//  - statuses[]: sent / delivered / read / failed for messages we sent → campaign stats
//  - messages[]: a customer wrote to us → reply tracking, WhatsApp name, lead, STOP opt-out
import { supabaseAdmin } from "@/lib/supabase";
import { checkAndMarkProcessed } from "@/lib/webhook/dedupe";
import { saveConversation } from "@/lib/webhook/conversation-helpers";
import { upsertLead } from "@/lib/webhook/lead-capture";
import { sendTextMessage } from "./client";

const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3 };
const OPT_OUT_TEXTS = new Set([
  "stop", "unsubscribe", "stop promotions", "stop offers", "stop messages", "no more messages",
  "band karo", "bandh karo", "बंद करो", "ਬੰਦ ਕਰੋ",
]);
const OPT_OUT_REPLY = "Done ji 🙏 You won't receive offers from Dhera Singh Jewellers on WhatsApp any more. You can still message us any time.";

interface WaStatus {
  id: string;
  status: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}

interface WaInbound {
  id: string;
  from?: string;
  from_user_id?: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  button?: { text?: string; payload?: string };
  interactive?: { button_reply?: { id?: string; title?: string }; list_reply?: { id?: string; title?: string } };
}

interface WaValue {
  metadata?: { phone_number_id?: string };
  contacts?: { wa_id?: string; user_id?: string; profile?: { name?: string } }[];
  statuses?: WaStatus[];
  messages?: WaInbound[];
}

export async function processWhatsAppWebhook(body: Record<string, unknown>): Promise<void> {
  const entries = (body.entry as { changes?: { field?: string; value?: WaValue }[] }[]) ?? [];
  for (const entry of entries) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages" || !change.value) continue;
      const value = change.value;
      for (const s of value.statuses ?? []) {
        try { await handleStatus(s); } catch (e) { console.error("WhatsApp status error:", e instanceof Error ? e.message : e); }
      }
      for (const m of value.messages ?? []) {
        try { await handleInbound(m, value); } catch (e) { console.error("WhatsApp inbound error:", e instanceof Error ? e.message : e); }
      }
    }
  }
}

/** Move a campaign recipient forward (sent → delivered → read); statuses can arrive out of order. */
async function handleStatus(s: WaStatus): Promise<void> {
  if (!s.id || !s.status) return;
  const { data: rows } = await supabaseAdmin
    .from("wa_broadcast_recipients")
    .select("id, status, contact_id")
    .eq("wa_message_id", s.id)
    .limit(1);
  const r = rows?.[0];
  if (!r) return; // not a campaign message

  const at = s.timestamp ? new Date(Number(s.timestamp) * 1000).toISOString() : new Date().toISOString();

  if (s.status === "failed") {
    const err = s.errors?.[0];
    await supabaseAdmin
      .from("wa_broadcast_recipients")
      .update({
        status: "failed",
        error_code: err?.code ?? null,
        error_message: (err?.error_data?.details ?? err?.message ?? err?.title ?? "Failed").slice(0, 500),
        failed_at: at,
      })
      .eq("id", r.id);
    if ((err?.code === 131050 || err?.code === 130403) && r.contact_id) {
      await supabaseAdmin.from("wa_contacts").update({ opted_in: false, opted_out_at: at, updated_at: at }).eq("id", r.contact_id);
    }
    return;
  }

  const rank = STATUS_RANK[s.status];
  if (!rank || r.status === "failed" || (STATUS_RANK[r.status] ?? 0) >= rank) return;
  const field = s.status === "delivered" ? "delivered_at" : s.status === "read" ? "read_at" : "sent_at";
  await supabaseAdmin
    .from("wa_broadcast_recipients")
    .update({ status: s.status, [field]: at, ...(s.status === "read" ? { delivered_at: at } : {}) })
    .eq("id", r.id)
    .is(field, null);
}

function inboundText(m: WaInbound): string {
  return (m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "").trim();
}

async function handleInbound(m: WaInbound, value: WaValue): Promise<void> {
  if (!m.id || (await checkAndMarkProcessed(`wa_msg_${m.id}`))) return;

  // Users who adopted a WhatsApp username may arrive without a phone number
  const phone = m.from ? `+${m.from.replace(/\D/g, "")}` : null;
  const profileName = value.contacts?.find((c) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id))?.profile?.name?.trim() || null;
  const text = inboundText(m);
  const now = new Date().toISOString();
  const optOut = OPT_OUT_TEXTS.has(text.toLowerCase().replace(/[.!]+$/g, "").trim());

  let contactId: string | null = null;
  if (phone) {
    const { data: existing } = await supabaseAdmin
      .from("wa_contacts")
      .select("id, name")
      .eq("phone_e164", phone)
      .maybeSingle();

    if (existing) {
      contactId = existing.id;
      await supabaseAdmin
        .from("wa_contacts")
        .update({
          wa_profile_name: profileName,
          last_inbound_at: now,
          updated_at: now,
          ...(optOut ? { opted_in: false, opted_out_at: now } : {}),
        })
        .eq("id", existing.id);
    } else {
      const { data: created } = await supabaseAdmin
        .from("wa_contacts")
        .insert({
          phone_e164: phone,
          name: profileName,
          wa_profile_name: profileName,
          source: "whatsapp_inbound",
          last_inbound_at: now,
          ...(optOut ? { opted_out_at: now } : {}),
        })
        .select("id")
        .single();
      contactId = created?.id ?? null;
    }

    // Reply to a campaign sent in the last 7 days
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { data: recent } = await supabaseAdmin
      .from("wa_broadcast_recipients")
      .select("id")
      .eq("phone_e164", phone)
      .is("replied_at", null)
      .gte("sent_at", weekAgo)
      .order("sent_at", { ascending: false })
      .limit(1);
    const repliedToCampaign = Boolean(recent?.length);
    if (repliedToCampaign) await supabaseAdmin.from("wa_broadcast_recipients").update({ replied_at: now }).eq("id", recent![0].id);

    // Lead: someone wrote to the shop on WhatsApp
    if (!optOut) {
      const leadId = await upsertLead("whatsapp", phone, {
        instagramName: undefined,
        entryPoint: repliedToCampaign ? "whatsapp_campaign_reply" : "whatsapp",
        lastUserMessageAt: new Date(),
      });
      if (leadId) {
        const { data: lead } = await supabaseAdmin.from("leads").select("name, phone_e164").eq("id", leadId).maybeSingle();
        await supabaseAdmin
          .from("leads")
          .update({
            needs_human: true,
            ...(lead?.phone_e164 ? {} : { phone_e164: phone, phone_raw: phone, phone_source: "whatsapp" }),
            ...(lead?.name || !profileName ? {} : { name: profileName }),
          })
          .eq("id", leadId);
        if (contactId) await supabaseAdmin.from("wa_contacts").update({ lead_id: leadId }).eq("id", contactId);
      }
    }
  }

  await saveConversation({
    platform: "whatsapp",
    sender_id: phone ?? m.from_user_id ?? "unknown",
    post_link: null,
    human_message: text || `[${m.type}]`,
    ai_response: optOut ? OPT_OUT_REPLY : null,
    status: optOut ? "opted_out" : "received",
    latency: 0,
    message_id: m.id,
    context: "whatsapp",
  });

  // The customer just wrote, so a free-form confirmation is allowed (24-hour window)
  if (optOut && phone) {
    const res = await sendTextMessage(phone, OPT_OUT_REPLY);
    if (res.error) console.error(`WhatsApp opt-out confirmation failed (${res.error.code}): ${res.error.message}`);
  }
}
