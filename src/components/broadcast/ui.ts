// src/components/broadcast/ui.ts
// Shared styles and helpers for the Broadcast tab (matches the rest of the dashboard).

export const inputClass =
  "w-full px-4 py-3 rounded-xl border border-[#EADDCD] bg-white text-[#1A1A1A] placeholder:text-[#C9C9C9] focus:outline-none focus:border-[#CFA052] transition-colors disabled:opacity-60";
export const labelClass = "block text-[10px] uppercase tracking-widest text-[#8A8A8A] font-bold mb-2";
export const cardClass = "bg-white p-6 md:p-8 rounded-[2rem] border border-[#EADDCD] shadow-[0_15px_50px_rgba(0,0,0,0.03)]";
export const primaryBtn =
  "inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-[#2A2A2A] text-white text-xs uppercase tracking-[0.15em] font-medium shadow-[0_4px_15px_rgba(0,0,0,0.1)] hover:bg-black transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const secondaryBtn =
  "inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full border border-[#EADDCD] bg-white text-[#2A2A2A] text-xs uppercase tracking-[0.12em] font-medium hover:border-[#CFA052] transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const dangerBtn =
  "inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full border border-red-200 bg-white text-red-700 text-xs uppercase tracking-[0.12em] font-medium hover:bg-red-50 transition-colors disabled:opacity-50";
export const chipClass = "inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium";

/** JSON fetch with the session cookie; throws the API's error message on failure. */
export async function api<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    ...init,
    headers: init.body && typeof init.body === "string" ? { "Content-Type": "application/json", ...init.headers } : init.headers,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    window.location.href = "/login?error=session_expired";
    throw new Error("Session expired");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

/**
 * Resize and re-encode a photo as JPEG in the browser (max edge 1600 px), so uploads stay well
 * under the 4.5 MB request limit and WhatsApp's 5 MB image limit.
 */
export async function compressImage(file: File, maxEdge = 1600, quality = 0.85): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Choose a JPG or PNG photo.");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process the image.");
  ctx.fillStyle = "#ffffff"; // transparent PNGs get a white background
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  if (!blob) throw new Error("Could not process the image.");
  return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
}

/** Upload an image for a template sample ("template") or a campaign header ("send"). */
export async function uploadImage(file: File, purpose: "template" | "send"): Promise<{ handle?: string; mediaId?: string }> {
  const form = new FormData();
  form.append("file", await compressImage(file));
  form.append("purpose", purpose);
  return api(`/api/whatsapp/media`, { method: "POST", body: form });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
