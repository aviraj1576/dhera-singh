// src/app/api/whatsapp/broadcasts/route.ts
// Admin: list campaigns; count an audience; send a test; create and start a campaign.
import { NextRequest, NextResponse, after } from "next/server";
import { requireStaff } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { whatsappConfig, listTemplates } from "@/lib/whatsapp/client";
import { templateShape, checkMapping, type ParamSource, type MetaTemplate } from "@/lib/whatsapp/templates";
import { createBroadcast, processBroadcast, sendTest, countAudience, statsFor, type Audience } from "@/lib/whatsapp/broadcast";
import { normalisePhone } from "@/lib/webhook/text-rules";
import { parseTags } from "@/lib/whatsapp/contacts-import";

// Sending continues in the background after the response, up to this many seconds per run.
export const maxDuration = 300;

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : (e as { message?: string })?.message ?? "Unknown error");

export async function GET(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;

  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get("count") === "1") {
      const tags = parseTags(searchParams.get("tags") ?? "");
      return NextResponse.json({ count: await countAudience({ tags }) });
    }

    const { data, error } = await supabaseAdmin
      .from("wa_broadcasts")
      .select("id, name, template_name, template_language, template_category, audience, status, last_error, created_at, started_at, completed_at")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;
    const stats = await statsFor((data ?? []).map((b) => b.id));
    return NextResponse.json({ broadcasts: (data ?? []).map((b) => ({ ...b, stats: stats[b.id] ?? null })) });
  } catch (e) {
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}

/**
 * POST {mode: "test" | "send", templateId, mapping, headerMediaId?, name?, tags?, testPhone?, testName?}
 * The template is re-read from Meta so only an APPROVED template is ever sent.
 */
export async function POST(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;
  if (!whatsappConfig().ready) {
    return NextResponse.json({ error: `WhatsApp is not connected yet. Missing: ${whatsappConfig().missing.join(", ")}` }, { status: 400 });
  }

  try {
    const body = await request.json();
    const mapping = (body.mapping ?? {}) as Record<string, ParamSource>;
    const headerMediaId = typeof body.headerMediaId === "string" && body.headerMediaId ? body.headerMediaId : null;

    const list = await listTemplates();
    if (list.error) return NextResponse.json({ error: `${list.error.code}: ${list.error.message}` }, { status: 502 });
    const template = (list.data ?? []).find((t: MetaTemplate) => t.id === body.templateId);
    if (!template) return NextResponse.json({ error: "Template not found" }, { status: 404 });
    if (template.status !== "APPROVED") return NextResponse.json({ error: `Template is ${template.status.toLowerCase()}; only approved templates can be sent.` }, { status: 400 });

    const problem = checkMapping(templateShape(template), mapping, headerMediaId);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    if (body.mode === "test") {
      const phone = normalisePhone(String(body.testPhone ?? ""));
      if (!phone) return NextResponse.json({ error: "Enter a valid number for the test." }, { status: 400 });
      const res = await sendTest({ phoneE164: phone, name: String(body.testName ?? "").trim() || null, template, mapping, headerMediaId });
      if (!res.ok) return NextResponse.json({ error: `WhatsApp refused the test (${res.error?.code}): ${res.error?.details ?? res.error?.message}` }, { status: 502 });
      return NextResponse.json({ success: true, messageId: res.messageId });
    }

    if (body.mode === "send") {
      const name = String(body.name ?? "").trim().slice(0, 120);
      if (!name) return NextResponse.json({ error: "Give the campaign a name." }, { status: 400 });
      const audience: Audience = { tags: Array.isArray(body.tags) ? parseTags(body.tags.join(",")) : [] };

      const { id, total } = await createBroadcast({ name, template, mapping, headerMediaId, audience, createdBy: auth.id });
      console.log(`📣 Campaign "${name}" (${id}) to ${total} contacts started by staff ${auth.id}`);
      after(async () => {
        try {
          await processBroadcast(id);
        } catch (e) {
          console.error(`❌ Campaign ${id} run failed:`, errorMessage(e));
        }
      });
      return NextResponse.json({ success: true, id, total });
    }

    return NextResponse.json({ error: "mode must be test or send" }, { status: 400 });
  } catch (e) {
    console.error("Broadcast POST error:", errorMessage(e));
    return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
  }
}
