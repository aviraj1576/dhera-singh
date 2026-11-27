// src/app/api/whatsapp/broadcasts/[id]/route.ts
// Admin: one campaign's progress, recipients and failure reasons; resume or cancel it.
import { NextRequest, NextResponse, after } from "next/server";
import { requireStaff } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { processBroadcast, statsFor } from "@/lib/whatsapp/broadcast";
import { SEND_ERROR_MEANINGS } from "@/lib/whatsapp/templates";

export const maxDuration = 300;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : (e as { message?: string })?.message ?? "Unknown error");

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") ?? "";

    const { data: broadcast, error } = await supabaseAdmin
      .from("wa_broadcasts")
      .select("id, name, template_name, template_language, template_category, template_components, audience, status, last_error, created_at, started_at, completed_at")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!broadcast) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });

    let q = supabaseAdmin
      .from("wa_broadcast_recipients")
      .select("id, phone_e164, name, status, error_code, error_message, sent_at, delivered_at, read_at, replied_at")
      .eq("broadcast_id", id)
      .order("created_at", { ascending: true })
      .limit(500);
    if (status === "replied") q = q.not("replied_at", "is", null);
    else if (status) q = q.eq("status", status);
    const { data: recipients, error: rError } = await q;
    if (rError) throw rError;

    const { data: failedRows } = await supabaseAdmin
      .from("wa_broadcast_recipients")
      .select("error_code")
      .eq("broadcast_id", id)
      .eq("status", "failed")
      .limit(10_000);
    const counts = new Map<number, number>();
    for (const r of failedRows ?? []) counts.set(r.error_code ?? 0, (counts.get(r.error_code ?? 0) ?? 0) + 1);
    const failureReasons = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([code, count]) => ({ code, count, meaning: SEND_ERROR_MEANINGS[code] ?? "Other error" }));

    const stats = (await statsFor([id]))[id] ?? null;
    return NextResponse.json({ broadcast, stats, recipients: recipients ?? [], failureReasons });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/** POST {action: "resume" | "cancel"} */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));

    if (body.action === "cancel") {
      const { error } = await supabaseAdmin
        .from("wa_broadcasts")
        .update({ status: "cancelled", completed_at: new Date().toISOString() })
        .eq("id", id)
        .in("status", ["queued", "sending", "failed"]);
      if (error) throw error;
      console.log(`⏹️ Campaign ${id} cancelled by staff ${auth.id}`);
      return NextResponse.json({ success: true });
    }

    if (body.action === "resume") {
      // A campaign stopped by an error (e.g. expired token) can be resumed once fixed
      const { error } = await supabaseAdmin
        .from("wa_broadcasts")
        .update({ status: "sending", last_error: null })
        .eq("id", id)
        .in("status", ["queued", "sending", "failed"]);
      if (error) throw error;
      after(async () => {
        try {
          await processBroadcast(id);
        } catch (e) {
          console.error(`❌ Campaign ${id} run failed:`, errorMessage(e));
        }
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}
