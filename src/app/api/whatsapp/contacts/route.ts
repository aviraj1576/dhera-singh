// src/app/api/whatsapp/contacts/route.ts
// Admin: WhatsApp contacts. GET list/search; POST import (CSV/paste), add one, or copy Instagram
// leads; PATCH opt-in/tags; DELETE.
import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { parseContactList, parseTags, type ParsedContact } from "@/lib/whatsapp/contacts-import";
import { normalisePhone } from "@/lib/webhook/text-rules";

const MAX_IMPORT = 10_000;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : (e as { message?: string })?.message ?? "Unknown error");

export async function GET(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    const search = (searchParams.get("search") ?? "").replace(/[,()*%\\:"]/g, " ").trim().slice(0, 60);
    const tag = searchParams.get("tag") ?? "";
    const filter = searchParams.get("filter") ?? "all"; // all | opted_in | not_opted_in | opted_out
    const page = Math.max(0, Number(searchParams.get("page") ?? 0) || 0);
    const pageSize = 50;

    let q = supabaseAdmin
      .from("wa_contacts")
      .select("id, phone_e164, name, wa_profile_name, tags, opted_in, opt_in_source, opted_in_at, opted_out_at, source, last_inbound_at, created_at", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(page * pageSize, page * pageSize + pageSize - 1);
    if (search) q = q.or(`name.ilike.%${search}%,wa_profile_name.ilike.%${search}%,phone_e164.ilike.%${search.replace(/\s/g, "")}%`);
    if (tag) q = q.contains("tags", [tag]);
    if (filter === "opted_in") q = q.eq("opted_in", true).is("opted_out_at", null);
    if (filter === "not_opted_in") q = q.eq("opted_in", false).is("opted_out_at", null);
    if (filter === "opted_out") q = q.not("opted_out_at", "is", null);

    const { data, count, error } = await q;
    if (error) throw error;

    // All tags in use, for filters and the campaign audience picker
    const { data: tagRows } = await supabaseAdmin.from("wa_contacts").select("tags").limit(10_000);
    const tags = [...new Set((tagRows ?? []).flatMap((r) => r.tags ?? []))].sort();

    return NextResponse.json({ contacts: data ?? [], total: count ?? 0, page, pageSize, tags });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/** Insert new contacts and merge into existing ones (by phone). Opted-out contacts stay opted out. */
async function upsertContacts(
  list: ParsedContact[],
  opts: { tags: string[]; optedIn: boolean; optInSource: string | null; source: string; leadIds?: Map<string, string> }
): Promise<{ added: number; updated: number }> {
  let added = 0;
  let updated = 0;
  const now = new Date().toISOString();

  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const { data: existing, error } = await supabaseAdmin
      .from("wa_contacts")
      .select("id, phone_e164, name, tags, opted_in, opted_out_at, opt_in_source, opted_in_at, source, lead_id")
      .in("phone_e164", chunk.map((c) => c.phone_e164));
    if (error) throw error;
    const byPhone = new Map((existing ?? []).map((e) => [e.phone_e164, e]));

    const rows = chunk.map((c) => {
      const e = byPhone.get(c.phone_e164);
      const optIn = opts.optedIn && !e?.opted_out_at;
      if (e) updated++;
      else added++;
      return {
        phone_e164: c.phone_e164,
        name: e?.name || c.name || null,
        tags: [...new Set([...(e?.tags ?? []), ...opts.tags])],
        opted_in: e?.opted_in || optIn,
        opt_in_source: e?.opted_in ? e.opt_in_source : optIn ? opts.optInSource : null,
        opted_in_at: e?.opted_in ? e.opted_in_at : optIn ? now : null,
        // Every row carries the same columns: in a bulk upsert, a missing column would be reset to its default
        source: e?.source ?? opts.source,
        lead_id: opts.leadIds?.get(c.phone_e164) ?? e?.lead_id ?? null,
        opted_out_at: e?.opted_out_at ?? null,
        updated_at: now,
      };
    });
    const { error: upsertError } = await supabaseAdmin.from("wa_contacts").upsert(rows, { onConflict: "phone_e164" });
    if (upsertError) throw upsertError;
  }
  return { added, updated };
}

export async function POST(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const tags = parseTags(String(body.tags ?? ""));
    const optedIn = body.optedIn === true;
    const optInSource = optedIn ? String(body.optInSource ?? "").trim().slice(0, 120) || "dashboard import" : null;

    if (body.action === "import") {
      const parsed = parseContactList(String(body.text ?? "").slice(0, 2_000_000));
      if (!parsed.contacts.length) return NextResponse.json({ error: "No valid phone numbers found." }, { status: 400 });
      if (parsed.contacts.length > MAX_IMPORT) return NextResponse.json({ error: `At most ${MAX_IMPORT} contacts per import.` }, { status: 400 });
      const result = await upsertContacts(parsed.contacts, { tags, optedIn, optInSource, source: "csv" });
      console.log(`👥 WhatsApp contacts import by staff ${auth.id}: ${result.added} added, ${result.updated} updated`);
      return NextResponse.json({ ...result, invalid: parsed.invalid.length, duplicates: parsed.duplicates });
    }

    if (body.action === "add") {
      const phone = normalisePhone(String(body.phone ?? ""));
      if (!phone) return NextResponse.json({ error: "Enter a valid mobile number (10 digits, or with + and country code)." }, { status: 400 });
      const name = String(body.name ?? "").trim().slice(0, 80) || null;
      const result = await upsertContacts([{ name, phone_e164: phone }], { tags, optedIn, optInSource, source: "manual" });
      return NextResponse.json(result);
    }

    if (body.action === "import_leads") {
      // Instagram leads agreed to a call about their enquiry, not to marketing: imported as NOT opted in.
      const { data: leads, error } = await supabaseAdmin
        .from("leads")
        .select("id, name, instagram_name, phone_e164")
        .not("phone_e164", "is", null)
        .limit(MAX_IMPORT);
      if (error) throw error;
      const list = (leads ?? [])
        .filter((l) => l.phone_e164)
        .map((l) => ({ name: l.name ?? l.instagram_name ?? null, phone_e164: l.phone_e164 as string }));
      if (!list.length) return NextResponse.json({ added: 0, updated: 0 });
      const leadIds = new Map((leads ?? []).map((l) => [l.phone_e164 as string, l.id as string]));
      const result = await upsertContacts(list, { tags: [...new Set([...tags, "instagram-lead"])], optedIn: false, optInSource: null, source: "instagram_lead", leadIds });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    console.error("WhatsApp contacts POST error:", errorMessage(e));
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/** PATCH {ids, optedIn?, optInSource?, addTags?, removeTags?} */
export async function PATCH(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === "string").slice(0, 1000) : [];
    if (!ids.length) return NextResponse.json({ error: "No contacts selected" }, { status: 400 });
    const now = new Date().toISOString();

    if (typeof body.optedIn === "boolean") {
      const update = body.optedIn
        ? { opted_in: true, opted_out_at: null, opted_in_at: now, opt_in_source: String(body.optInSource ?? "marked by staff").slice(0, 120), updated_at: now }
        : { opted_in: false, updated_at: now };
      const { error } = await supabaseAdmin.from("wa_contacts").update(update).in("id", ids);
      if (error) throw error;
    }

    const addTags = parseTags(String(body.addTags ?? ""));
    const removeTags = parseTags(String(body.removeTags ?? ""));
    if (addTags.length || removeTags.length) {
      const { data, error } = await supabaseAdmin.from("wa_contacts").select("id, tags").in("id", ids);
      if (error) throw error;
      for (const c of data ?? []) {
        const next = [...new Set([...(c.tags ?? []), ...addTags])].filter((t) => !removeTags.includes(t));
        await supabaseAdmin.from("wa_contacts").update({ tags: next, updated_at: now }).eq("id", c.id);
      }
    }
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const ids: string[] = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === "string").slice(0, 1000) : [];
    if (!ids.length) return NextResponse.json({ error: "No contacts selected" }, { status: 400 });
    const { error } = await supabaseAdmin.from("wa_contacts").delete().in("id", ids);
    if (error) throw error;
    return NextResponse.json({ success: true, deleted: ids.length });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}
