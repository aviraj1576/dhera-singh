// src/app/api/whatsapp/media/route.ts
// Admin: upload an image. purpose=template → sample for a new template's image header (header_handle);
// purpose=send → image sent in a campaign's header (media ID, valid 30 days).
import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { whatsappConfig, uploadMediaForSending, uploadTemplateSample } from "@/lib/whatsapp/client";

const ALLOWED = new Set(["image/jpeg", "image/png"]);
const MAX_BYTES = 4_500_000; // Vercel's request limit; WhatsApp allows 5 MB. The dashboard compresses first.

export async function POST(request: NextRequest) {
  const auth = await requireStaff(request, ["admin"]);
  if (auth instanceof NextResponse) return auth;
  if (!whatsappConfig().ready) {
    return NextResponse.json({ error: `WhatsApp is not connected yet. Missing: ${whatsappConfig().missing.join(", ")}` }, { status: 400 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a file upload" }, { status: 400 });
  }
  const file = form.get("file");
  const purpose = form.get("purpose");
  if (!(file instanceof File)) return NextResponse.json({ error: "No file" }, { status: 400 });
  if (!ALLOWED.has(file.type)) return NextResponse.json({ error: "Use a JPG or PNG image" }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: "Image is too large (max 4.5 MB)" }, { status: 400 });

  const bytes = await file.arrayBuffer();
  const name = file.name.replace(/[^\w.-]/g, "_").slice(0, 80) || "image.jpg";

  if (purpose === "template") {
    const res = await uploadTemplateSample(bytes, file.type, name);
    if (res.error) return NextResponse.json({ error: `Upload failed: ${res.error.message}` }, { status: 502 });
    return NextResponse.json({ handle: res.data!.handle });
  }
  if (purpose === "send") {
    const res = await uploadMediaForSending(bytes, file.type, name);
    if (res.error) return NextResponse.json({ error: `Upload failed: ${res.error.message}` }, { status: 502 });
    return NextResponse.json({ mediaId: res.data!.id });
  }
  return NextResponse.json({ error: "purpose must be template or send" }, { status: 400 });
}
