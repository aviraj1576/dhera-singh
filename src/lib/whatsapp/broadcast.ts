// src/lib/whatsapp/broadcast.ts
// Campaign engine: queue recipients, then send in small claimed batches so a run can stop at any
// point (timeout, crash, rate limit) and be resumed without sending anyone the message twice.
import { supabaseAdmin } from "@/lib/supabase";
import { sendTemplateMessage, type WaError } from "./client";
import { buildSendComponents, type MetaTemplate, type ParamSource } from "./templates";

const BATCH_SIZE = 25;
const CONCURRENCY = 5;
const STALE_CLAIM_MS = 5 * 60 * 1000;
/** Retry later (requeue): throughput and pair-rate limits. */
const RATE_LIMIT_CODES = new Set([130429, 131056, 80007, 4]);
/** Stop the whole campaign: nothing else will go through either. */
const FATAL_CODES = new Set([190, 131048, 132001, 132015, 132016]);
/** The person doesn't want marketing from us: never include them again. */
const OPT_OUT_CODES = new Set([131050, 130403]);

export interface Audience {
  tags?: string[];
}

export interface BroadcastRow {
  id: string;
  name: string;
  template_name: string;
  template_language: string;
  template_category: string | null;
  template_components: MetaTemplate["components"];
  parameter_format: string | null;
  param_mapping: Record<string, ParamSource>;
  header_media_id: string | null;
  audience: Audience;
  status: string;
  last_error: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opted-in contacts (never opted out) matching the audience. */
export async function resolveAudience(audience: Audience): Promise<{ id: string; phone_e164: string; name: string | null; wa_profile_name: string | null }[]> {
  const out: { id: string; phone_e164: string; name: string | null; wa_profile_name: string | null }[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    let q = supabaseAdmin
      .from("wa_contacts")
      .select("id, phone_e164, name, wa_profile_name")
      .eq("opted_in", true)
      .is("opted_out_at", null)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (audience.tags?.length) q = q.overlaps("tags", audience.tags);
    const { data, error } = await q;
    if (error) throw new Error(`Could not load contacts: ${error.message}`);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export async function countAudience(audience: Audience): Promise<number> {
  let q = supabaseAdmin
    .from("wa_contacts")
    .select("id", { count: "exact", head: true })
    .eq("opted_in", true)
    .is("opted_out_at", null);
  if (audience.tags?.length) q = q.overlaps("tags", audience.tags);
  const { count, error } = await q;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Create the campaign and queue one recipient row per contact. */
export async function createBroadcast(input: {
  name: string;
  template: MetaTemplate;
  mapping: Record<string, ParamSource>;
  headerMediaId: string | null;
  audience: Audience;
  createdBy: string;
}): Promise<{ id: string; total: number }> {
  const contacts = await resolveAudience(input.audience);
  if (!contacts.length) throw new Error("No opted-in contacts match this audience.");

  const { data: broadcast, error } = await supabaseAdmin
    .from("wa_broadcasts")
    .insert({
      name: input.name,
      template_name: input.template.name,
      template_language: input.template.language,
      template_category: input.template.category,
      template_components: input.template.components,
      parameter_format: input.template.parameter_format ?? null,
      param_mapping: input.mapping,
      header_media_id: input.headerMediaId,
      audience: input.audience,
      status: "queued",
      created_by: input.createdBy,
    })
    .select("id")
    .single();
  if (error || !broadcast) throw new Error(`Could not create the campaign: ${error?.message}`);

  for (let i = 0; i < contacts.length; i += 500) {
    const rows = contacts.slice(i, i + 500).map((c) => ({
      broadcast_id: broadcast.id,
      contact_id: c.id,
      phone_e164: c.phone_e164,
      name: c.name ?? c.wa_profile_name ?? null,
    }));
    const { error: insertError } = await supabaseAdmin.from("wa_broadcast_recipients").insert(rows);
    if (insertError) {
      await supabaseAdmin.from("wa_broadcasts").update({ status: "failed", last_error: insertError.message }).eq("id", broadcast.id);
      throw new Error(`Could not queue recipients: ${insertError.message}`);
    }
  }

  return { id: broadcast.id, total: contacts.length };
}

/** One message to one number, for "Send test". Nothing is stored. */
export async function sendTest(input: {
  phoneE164: string;
  name: string | null;
  template: MetaTemplate;
  mapping: Record<string, ParamSource>;
  headerMediaId: string | null;
}): Promise<{ ok: boolean; error?: WaError; messageId?: string }> {
  const res = await sendTemplateMessage(input.phoneE164, {
    name: input.template.name,
    language: input.template.language,
    components: buildSendComponents(input.template, input.mapping, input.name, input.headerMediaId),
  });
  if (res.error) return { ok: false, error: res.error };
  return { ok: true, messageId: res.data?.messages?.[0]?.id };
}

async function loadBroadcast(id: string): Promise<BroadcastRow | null> {
  const { data } = await supabaseAdmin.from("wa_broadcasts").select("*").eq("id", id).maybeSingle();
  return (data as BroadcastRow | null) ?? null;
}

/**
 * Send queued messages until none are left or the time budget runs out. Safe to call again at
 * any time (and in parallel): each recipient is claimed atomically before sending.
 */
export async function processBroadcast(id: string, budgetMs = 240_000): Promise<{ sent: number; failed: number; remaining: boolean }> {
  const deadline = Date.now() + budgetMs;
  let sent = 0;
  let failed = 0;

  const b = await loadBroadcast(id);
  if (!b || ["completed", "cancelled", "failed"].includes(b.status)) return { sent, failed, remaining: false };

  await supabaseAdmin
    .from("wa_broadcasts")
    .update({ status: "sending", ...(b.started_at ? {} : { started_at: new Date().toISOString() }) })
    .eq("id", id)
    .in("status", ["queued", "sending"]);

  // Claims left behind by a run that died mid-batch go back in the queue
  await supabaseAdmin
    .from("wa_broadcast_recipients")
    .update({ status: "queued", claimed_at: null })
    .eq("broadcast_id", id)
    .eq("status", "sending")
    .lt("claimed_at", new Date(Date.now() - STALE_CLAIM_MS).toISOString());

  const template = { name: b.template_name, components: b.template_components, parameter_format: b.parameter_format ?? undefined };
  let stopReason: string | null = null;

  while (Date.now() < deadline && !stopReason) {
    const current = await loadBroadcast(id);
    if (!current || current.status === "cancelled") return { sent, failed, remaining: false };

    const { data: candidates } = await supabaseAdmin
      .from("wa_broadcast_recipients")
      .select("id")
      .eq("broadcast_id", id)
      .eq("status", "queued")
      .order("created_at", { ascending: true })
      .limit(BATCH_SIZE);
    if (!candidates?.length) break;

    const { data: claimed, error: claimError } = await supabaseAdmin
      .from("wa_broadcast_recipients")
      .update({ status: "sending", claimed_at: new Date().toISOString() })
      .in("id", candidates.map((c) => c.id))
      .eq("status", "queued")
      .select("id, phone_e164, name, contact_id");
    if (claimError) {
      stopReason = `Database error: ${claimError.message}`;
      break;
    }

    let rateLimited = false;
    const queue = [...(claimed ?? [])];
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        for (let r = queue.shift(); r; r = queue.shift()) {
          if (stopReason) {
            await supabaseAdmin.from("wa_broadcast_recipients").update({ status: "queued", claimed_at: null }).eq("id", r.id);
            continue;
          }
          const res = await sendTemplateMessage(r.phone_e164, {
            name: b.template_name,
            language: b.template_language,
            components: buildSendComponents(template, b.param_mapping, r.name, b.header_media_id),
          });
          const now = new Date().toISOString();

          if (!res.error) {
            sent++;
            await supabaseAdmin
              .from("wa_broadcast_recipients")
              .update({ status: "sent", wa_message_id: res.data?.messages?.[0]?.id ?? null, sent_at: now, claimed_at: null })
              .eq("id", r.id);
            continue;
          }

          const code = res.error.code;
          if (RATE_LIMIT_CODES.has(code)) {
            rateLimited = true;
            await supabaseAdmin.from("wa_broadcast_recipients").update({ status: "queued", claimed_at: null }).eq("id", r.id);
            continue;
          }
          if (FATAL_CODES.has(code)) stopReason = `${code}: ${res.error.message}`;

          failed++;
          await supabaseAdmin
            .from("wa_broadcast_recipients")
            .update({ status: "failed", error_code: code, error_message: (res.error.details ?? res.error.message).slice(0, 500), failed_at: now, claimed_at: null })
            .eq("id", r.id);
          if (OPT_OUT_CODES.has(code) && r.contact_id) {
            await supabaseAdmin.from("wa_contacts").update({ opted_in: false, opted_out_at: now, updated_at: now }).eq("id", r.contact_id);
          }
        }
      })
    );

    if (rateLimited) await sleep(3000);
  }

  if (stopReason) {
    console.error(`❌ Broadcast ${id} stopped: ${stopReason}`);
    await supabaseAdmin.from("wa_broadcasts").update({ status: "failed", last_error: stopReason }).eq("id", id);
    return { sent, failed, remaining: false };
  }

  const { count: left } = await supabaseAdmin
    .from("wa_broadcast_recipients")
    .select("id", { count: "exact", head: true })
    .eq("broadcast_id", id)
    .in("status", ["queued", "sending"]);

  if (!left) {
    await supabaseAdmin
      .from("wa_broadcasts")
      .update({ status: "completed", completed_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "sending");
  }
  console.log(`📣 Broadcast ${id}: ${sent} sent, ${failed} failed this run, ${left ?? 0} left`);
  return { sent, failed, remaining: (left ?? 0) > 0 };
}

export interface BroadcastStats {
  total: number;
  pending: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  replied: number;
}

export async function statsFor(ids: string[]): Promise<Record<string, BroadcastStats>> {
  if (!ids.length) return {};
  const { data } = await supabaseAdmin.from("wa_broadcast_stats").select("*").in("broadcast_id", ids);
  const out: Record<string, BroadcastStats> = {};
  for (const row of data ?? []) {
    out[row.broadcast_id] = {
      total: Number(row.total), pending: Number(row.pending), sent: Number(row.sent), delivered: Number(row.delivered),
      read: Number(row.read), failed: Number(row.failed), replied: Number(row.replied),
    };
  }
  return out;
}
