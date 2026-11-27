// src/app/api/whatsapp/templates/route.ts
// Admin: list WhatsApp templates (from Meta), submit a new one for approval, delete one.
import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { whatsappConfig, listTemplates, createTemplate, deleteTemplate } from "@/lib/whatsapp/client";
import { validateTemplateDraft, buildCreatePayload, type TemplateDraft } from "@/lib/whatsapp/templates";

function notConfigured() {
  return NextResponse.json({ error: `WhatsApp is not connected yet. Missing: ${whatsappConfig().missing.join(", ")}` }, { status: 400 });
}

export async function GET(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;
  if (!whatsappConfig().ready) return notConfigured();

  const res = await listTemplates();
  if (res.error) return NextResponse.json({ error: `${res.error.code}: ${res.error.message}` }, { status: 502 });

  const order: Record<string, number> = { APPROVED: 0, PENDING: 1, IN_APPEAL: 1, REJECTED: 2, PAUSED: 3, DISABLED: 4 };
  const templates = (res.data ?? [])
    .filter((t) => t.status !== "DELETED" && t.status !== "PENDING_DELETION")
    .sort((a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5) || a.name.localeCompare(b.name));
  return NextResponse.json({ templates });
}

export async function POST(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;
  if (!whatsappConfig().ready) return notConfigured();

  let draft: TemplateDraft;
  try {
    draft = (await request.json()) as TemplateDraft;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  if (!draft || typeof draft !== "object" || typeof draft.body !== "string") {
    return NextResponse.json({ error: "Invalid template" }, { status: 400 });
  }
  draft = { ...draft, footer: draft.footer ?? "", buttons: Array.isArray(draft.buttons) ? draft.buttons : [], examples: draft.examples ?? {} };

  const check = validateTemplateDraft(draft);
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

  const res = await createTemplate(buildCreatePayload(draft));
  if (res.error) {
    const hint = res.error.subcode === 2388024 || /already exists/i.test(res.error.message)
      ? " A template with this name and language already exists — choose another name."
      : "";
    return NextResponse.json({ error: `Meta refused the template: ${res.error.message}.${hint}` }, { status: 400 });
  }
  console.log(`📝 WhatsApp template "${draft.name}" submitted by staff ${auth.id}: ${res.data?.status}`);
  return NextResponse.json({ success: true, template: res.data });
}

export async function DELETE(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;
  if (!whatsappConfig().ready) return notConfigured();

  const { searchParams } = new URL(request.url);
  const name = searchParams.get("name") ?? "";
  const id = searchParams.get("id") ?? undefined;
  if (!/^[a-z0-9_]+$/.test(name)) return NextResponse.json({ error: "Template name required" }, { status: 400 });

  const res = await deleteTemplate(name, id);
  if (res.error) return NextResponse.json({ error: `${res.error.code}: ${res.error.message}` }, { status: 502 });
  console.log(`🗑️ WhatsApp template "${name}" deleted by staff ${auth.id}`);
  return NextResponse.json({ success: true });
}
