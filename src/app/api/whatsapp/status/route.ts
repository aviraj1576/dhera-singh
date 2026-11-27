// src/app/api/whatsapp/status/route.ts
// Admin: is WhatsApp connected? Number, quality, messaging limit, webhook subscription, contact counts.
import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { whatsappConfig, getPhoneNumberInfo, getSubscribedApps, subscribeApp } from "@/lib/whatsapp/client";

export async function GET(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  const cfg = whatsappConfig();
  // A plain select: count-only (HEAD) requests come back without an error when the table is missing
  const probe = await supabaseAdmin.from("wa_broadcast_stats").select("broadcast_id").limit(1);
  const [optedIn, total, optedOut] = await Promise.all([
    supabaseAdmin.from("wa_contacts").select("id", { count: "exact", head: true }).eq("opted_in", true).is("opted_out_at", null),
    supabaseAdmin.from("wa_contacts").select("id", { count: "exact", head: true }),
    supabaseAdmin.from("wa_contacts").select("id", { count: "exact", head: true }).not("opted_out_at", "is", null),
  ]);
  const tablesReady = !probe.error;
  const contacts = { optedIn: optedIn.count ?? 0, total: total.count ?? 0, optedOut: optedOut.count ?? 0 };

  if (!cfg.ready) {
    return NextResponse.json({ ready: false, missing: cfg.missing, appIdSet: Boolean(cfg.appId), tablesReady, contacts });
  }

  const [phone, apps] = await Promise.all([getPhoneNumberInfo(), getSubscribedApps()]);
  return NextResponse.json({
    ready: !phone.error,
    missing: [],
    appIdSet: Boolean(cfg.appId),
    tablesReady,
    phone: phone.data ?? null,
    phoneError: phone.error ? `${phone.error.code}: ${phone.error.message}` : null,
    webhookSubscribed: apps.error ? null : (apps.data?.data?.length ?? 0) > 0,
    contacts,
  });
}

/** POST {action: "subscribe"}: subscribe this app to the WhatsApp account's webhooks. */
export async function POST(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  const body = await request.json().catch(() => ({}));
  if (body.action !== "subscribe") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  if (!whatsappConfig().ready) return NextResponse.json({ error: "WhatsApp is not configured" }, { status: 400 });

  const res = await subscribeApp();
  if (res.error) return NextResponse.json({ error: `${res.error.code}: ${res.error.message}` }, { status: 502 });
  return NextResponse.json({ success: true });
}
