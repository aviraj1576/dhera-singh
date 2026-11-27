// src/lib/webhook/lead-capture.ts
// Leads: one row per customer (platform + IGSID). Captures name and phone with consent,
// records which products they were shown, and handles DELETE / STOP.
import { supabaseAdmin } from "@/lib/supabase";
import { extractPhone, extractName, isRefusal } from "./text-rules";

export { extractPhone, redactPhone, processControlKeywords } from "./text-rules";

const LEAD_RETENTION_MONTHS = 12;
const DECLINE_COOLDOWN_DAYS = 30;
const MAX_ASKS_PER_WEEK = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Version of the consent wording below; stored with every captured number. */
export const PHONE_CONSENT_VERSION = "v1";
export const ASK_NAME_TEXT = "May I know your name, ji? 🙏";
export const ASK_PHONE_TEXT =
  "And your mobile number so our team can call you? We use it only for this enquiry. Reply DELETE any time to remove your details. 🙏";

/** Conversation rows for one customer are stored under these platform values. */
const CONVERSATION_PLATFORMS = ["instagram_dm", "instagram_comment"];

export interface Lead {
  id: string;
  name: string | null;
  phone_e164: string | null;
  capture_stage: "none" | "asked_name" | "asked_phone" | "complete" | "declined" | string;
  asks_count: number | null;
  last_ask_at: string | null;
  contact_status: string | null;
  needs_human: boolean | null;
}

export async function getLead(platform: string, platformUserId: string): Promise<Lead | null> {
  const { data, error } = await supabaseAdmin
    .from("leads")
    .select("id, name, phone_e164, capture_stage, asks_count, last_ask_at, contact_status, needs_human")
    .eq("platform", platform)
    .eq("platform_user_id", platformUserId)
    .maybeSingle();
  if (error) console.error("Get lead error:", error.message);
  return (data as Lead | null) ?? null;
}

/**
 * Create the lead on first contact, or refresh it. `entry_point` and `source_reel_code` keep the
 * value from the first contact. Returns the lead ID ("" on failure).
 */
export async function upsertLead(
  platform: string,
  platformUserId: string,
  data: {
    username?: string;
    instagramName?: string;
    entryPoint: string;
    sourceReelCode?: string;
    lastUserMessageAt?: Date;
  }
): Promise<string> {
  try {
    const now = new Date().toISOString();
    const lastUserMessageAt = (data.lastUserMessageAt ?? new Date()).toISOString();
    const existing = await getLead(platform, platformUserId);

    if (existing) {
      const updates: Record<string, unknown> = { last_seen_at: now, last_user_message_at: lastUserMessageAt };
      if (data.username) updates.username = data.username;
      if (data.instagramName) updates.instagram_name = data.instagramName;
      const { error } = await supabaseAdmin.from("leads").update(updates).eq("id", existing.id);
      if (error) console.error("Update lead error:", error.message);
      return existing.id;
    }

    const { data: created, error } = await supabaseAdmin
      .from("leads")
      .insert({
        platform,
        platform_user_id: platformUserId,
        username: data.username ?? null,
        instagram_name: data.instagramName ?? null,
        entry_point: data.entryPoint,
        source_reel_code: data.sourceReelCode ?? null,
        last_user_message_at: lastUserMessageAt,
        last_seen_at: now,
      })
      .select("id")
      .single();

    if (error) {
      // Two events for a new customer can race; the other one created the row.
      if (error.code === "23505") return (await getLead(platform, platformUserId))?.id ?? "";
      console.error("Insert lead error:", error.message);
      return "";
    }
    return created.id;
  } catch (e) {
    console.error("Upsert lead error:", e);
    return "";
  }
}

export async function updateLeadInstagramName(platform: string, platformUserId: string, instagramName: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("leads")
    .update({ instagram_name: instagramName })
    .eq("platform", platform)
    .eq("platform_user_id", platformUserId);
  if (error) console.error("Update IG name error:", error.message);
}

/** May the bot ask this lead for their name / number now? (Max 2 asks per 7 days, 30 days after "no".) */
export function canAskForContact(lead: Lead | null, opts: { force?: boolean } = {}): boolean {
  if (!lead) return true;
  if (lead.phone_e164 || lead.capture_stage === "complete") return false;
  if (lead.contact_status === "stopped") return false;
  if (opts.force) return true;
  const lastAsk = lead.last_ask_at ? new Date(lead.last_ask_at).getTime() : 0;
  if (lead.capture_stage === "declined" && Date.now() - lastAsk < DECLINE_COOLDOWN_DAYS * DAY_MS) return false;
  if ((lead.asks_count ?? 0) >= MAX_ASKS_PER_WEEK && Date.now() - lastAsk < 7 * DAY_MS) return false;
  return true;
}

/**
 * Record that the bot is asking for contact details and return the question to send
 * (name first, then phone), or null if it shouldn't ask now. `force` is the callback ice
 * breaker: the customer asked to be called, so asking again is fine even after a "no".
 */
export async function startContactCapture(
  platform: string,
  platformUserId: string,
  opts: { force?: boolean; needsHuman?: boolean } = {}
): Promise<string | null> {
  const lead = await getLead(platform, platformUserId);
  if (!lead || !canAskForContact(lead, opts)) return null;

  const stage = lead.name ? "asked_phone" : "asked_name";
  const weekAgo = Date.now() - 7 * DAY_MS;
  const lastAsk = lead.last_ask_at ? new Date(lead.last_ask_at).getTime() : 0;
  const asks = lastAsk > weekAgo ? (lead.asks_count ?? 0) + 1 : 1;

  const updates: Record<string, unknown> = { capture_stage: stage, asks_count: asks, last_ask_at: new Date().toISOString() };
  if (opts.needsHuman) updates.needs_human = true;
  const { error } = await supabaseAdmin.from("leads").update(updates).eq("id", lead.id);
  if (error) console.error("Start capture error:", error.message);

  return stage === "asked_name" ? ASK_NAME_TEXT : ASK_PHONE_TEXT;
}

/**
 * The customer typed a phone number (at any stage): save it with consent, take a name from the
 * same message if we don't have one ("Rahul 98765 43210"), and flag the lead for a call.
 */
export async function capturePhone(
  platform: string,
  platformUserId: string,
  text: string
): Promise<{ handled: boolean; reply?: string }> {
  const phone = extractPhone(text);
  if (!phone) return { handled: false };

  const lead = await getLead(platform, platformUserId);
  if (!lead) return { handled: false };

  const name = lead.name ?? extractName(text);
  const now = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from("leads")
    .update({
      ...(name && !lead.name ? { name } : {}),
      phone_e164: phone.e164,
      phone_raw: phone.raw,
      phone_consent_at: now,
      phone_consent_version: PHONE_CONSENT_VERSION,
      phone_source: "typed_in_chat",
      capture_stage: "complete",
      needs_human: true,
      contact_status: "contact_requested",
      last_user_message_at: now,
    })
    .eq("id", lead.id);

  if (error) {
    console.error("Capture phone error:", error.message);
    return { handled: false };
  }

  return {
    handled: true,
    reply: `Thank you ${name ? `${name} ji` : "ji"} 🙏 We have noted your number ending ${phone.e164.slice(-4)}. Our team will call you. Reply DELETE any time to remove your details.`,
  };
}

/**
 * Replies while the bot is waiting for a name or number: a name moves on to the phone ask,
 * "no" / "later" stops asking for 30 days. Anything else is handled as a normal message.
 */
export async function handleCaptureStage(
  platform: string,
  platformUserId: string,
  text: string
): Promise<{ handled: boolean; reply?: string }> {
  const lead = await getLead(platform, platformUserId);
  if (!lead || (lead.capture_stage !== "asked_name" && lead.capture_stage !== "asked_phone")) return { handled: false };

  if (isRefusal(text)) {
    const { error } = await supabaseAdmin
      .from("leads")
      .update({ capture_stage: "declined", last_ask_at: new Date().toISOString() })
      .eq("id", lead.id);
    if (error) console.error("Decline capture error:", error.message);
    return { handled: true, reply: "No problem ji 🙏 Feel free to ask anything about our designs." };
  }

  if (lead.capture_stage === "asked_name") {
    const name = extractName(text);
    if (!name) return { handled: false };
    const { error } = await supabaseAdmin
      .from("leads")
      .update({ name, capture_stage: "asked_phone", last_ask_at: new Date().toISOString() })
      .eq("id", lead.id);
    if (error) {
      console.error("Save name error:", error.message);
      return { handled: false };
    }
    return { handled: true, reply: `Thank you ${name} ji 🙏 ${ASK_PHONE_TEXT}` };
  }

  return { handled: false };
}

/** Record that products were shown to a lead (one row per lead, reel, product and source). */
export async function recordLeadInterest(leadId: string, reelCode: string, productId: string, source: string): Promise<void> {
  if (!leadId) return;
  try {
    const now = new Date().toISOString();
    const { data: existing } = await supabaseAdmin
      .from("lead_interests")
      .select("id")
      .eq("lead_id", leadId)
      .eq("reel_code", reelCode)
      .eq("product_id", productId)
      .eq("source", source)
      .limit(1);

    const { error } = existing?.length
      ? await supabaseAdmin.from("lead_interests").update({ shown_at: now }).eq("id", existing[0].id)
      : await supabaseAdmin.from("lead_interests").insert({ lead_id: leadId, reel_code: reelCode, product_id: productId, source, shown_at: now });
    if (error) console.error("Record lead interest error:", error.message);
  } catch (e) {
    console.error("Record lead interest error:", e);
  }
}

export async function markLeadInterestSelected(leadId: string, reelCode: string, productId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("lead_interests")
    .update({ selected_at: new Date().toISOString() })
    .eq("lead_id", leadId)
    .eq("reel_code", reelCode)
    .eq("product_id", productId);
  if (error) console.error("Mark interest selected error:", error.message);
}

/** DELETE: remove the lead and everything stored about this sender, then confirm. */
export async function executeDelete(senderId: string, platform: string): Promise<string> {
  const lead = await getLead(platform, senderId);
  const steps = [
    lead ? supabaseAdmin.from("lead_interests").delete().eq("lead_id", lead.id) : null,
    supabaseAdmin.from("reel_context").delete().eq("sender_id", senderId),
    supabaseAdmin.from("message_buffer").delete().eq("sender_id", senderId),
    supabaseAdmin.from("conversations").delete().eq("sender_id", senderId).in("platform", CONVERSATION_PLATFORMS),
    supabaseAdmin.from("outbound_messages").delete().eq("recipient_id", senderId),
  ];

  let failed = false;
  for (const step of steps) {
    if (!step) continue;
    const { error } = await step;
    if (error) {
      failed = true;
      console.error("Delete step error:", error.message);
    }
  }
  if (lead) {
    const { error } = await supabaseAdmin.from("leads").delete().eq("id", lead.id);
    if (error) {
      failed = true;
      console.error("Delete lead error:", error.message);
    }
  }

  if (failed) return "Sorry ji, we could not remove all your details just now. Please email dherasinghjewellers@gmail.com and we will do it for you. 🙏";
  return "Your details have been removed. Thank you for contacting Dhera Singh Jewellers. 🙏";
}

/** STOP: no more contact asks; the customer can still message us. */
export async function executeStop(senderId: string, platform: string): Promise<string> {
  const { error } = await supabaseAdmin
    .from("leads")
    .update({ capture_stage: "declined", contact_status: "stopped", last_ask_at: new Date().toISOString() })
    .eq("platform", platform)
    .eq("platform_user_id", senderId);
  if (error) console.error("Execute stop error:", error.message);
  return "Done ji 🙏 We won't ask for your details again. Reply DELETE to remove your data entirely.";
}

/**
 * Retention (not scheduled yet): delete leads with no activity for 12 months, but only
 * anonymise those who asked to be called, so the call record survives without personal data.
 */
export async function runRetentionJob(): Promise<{ deleted: number; anonymized: number }> {
  const cutoff = new Date(Date.now() - LEAD_RETENTION_MONTHS * 30 * DAY_MS).toISOString();
  const { data: oldLeads, error } = await supabaseAdmin
    .from("leads")
    .select("id, contact_status")
    .lt("last_seen_at", cutoff);
  if (error) {
    console.error("Retention job error:", error.message);
    return { deleted: 0, anonymized: 0 };
  }

  let deleted = 0;
  let anonymized = 0;
  for (const lead of oldLeads ?? []) {
    if (lead.contact_status === "contact_requested") {
      await supabaseAdmin
        .from("leads")
        .update({ name: null, phone_e164: null, phone_raw: null, instagram_name: null, username: null, platform_user_id: `anon_${lead.id}` })
        .eq("id", lead.id);
      anonymized++;
    } else {
      await supabaseAdmin.from("lead_interests").delete().eq("lead_id", lead.id);
      await supabaseAdmin.from("leads").delete().eq("id", lead.id);
      deleted++;
    }
  }
  return { deleted, anonymized };
}
