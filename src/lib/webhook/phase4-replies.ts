// src/lib/webhook/phase4-replies.ts
import { supabaseAdmin } from "@/lib/supabase";

export { shouldReplyToComment, shouldSkipComment } from "./text-rules";

const MAX_DM_BYTES = 900; // Instagram limits a DM to ~1000 bytes of UTF-8; leave margin
const RATES_STALE_HOURS = 36;
const IST = "Asia/Kolkata";

/** A products row as the bot uses it. Numeric columns arrive from PostgREST as numbers or strings. */
export interface Product {
  id: string;
  product_id?: string;
  name: string;
  label?: string | null;
  purity?: string | null;
  weight_grams?: number | string | null;
  calculated_price?: number | string | null;
  fixed_price?: number | string | null;
  making_charges_percent?: number | string | null;
  stone_value?: number | string | null;
  diamond_value?: number | string | null;
  polki_value?: number | string | null;
  description?: string | null;
  is_combo?: boolean | null;
  display_order?: number | null;
}

const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;

/** A product's selling price: fixed price if set, else the calculated price. Null = price on request. */
export function productPrice(p: { fixed_price?: unknown; calculated_price?: unknown }): number | null {
  const fixed = Number(p.fixed_price);
  if (p.fixed_price != null && fixed > 0) return fixed;
  const calc = Number(p.calculated_price);
  if (p.calculated_price != null && calc > 0) return calc;
  return null;
}

const rupees = (n: number | string) => `₹${Number(n).toLocaleString("en-IN")}`;

/**
 * The single private reply to a commenter: every product on the reel, within Instagram's size
 * limit. Lines that don't fit are replaced by "+N more: reply MORE"; the footer is always kept.
 */
export async function buildFirstCommentDM(
  products: Product[],
  _senderId: string,
  isFirstMessageToday: boolean,
  askForContact = true
): Promise<string> {
  const showWeight = await getConfigBool("reply_show_weight", true);
  const showMaking = await getConfigBool("reply_show_making", false);
  const several = products.length > 1;

  let header = "Sat Shri Akal Ji 🙏 ";
  if (isFirstMessageToday) header += "This is Dhera Singh Jewellers' automated assistant. ";
  header += several ? "Here are the designs on this reel:\n\n" : "Here are the details:\n\n";

  const contactAsk = askForContact
    ? " May I know your name and mobile number so our team can call you? 🙏"
    : " Any questions, just reply here 🙏";
  const footer = several ? `\n\nReply a number for full details.${contactAsk}` : `\n\n${contactAsk.trim()}`;

  const lines = products.map((p, i) => buildProductLine(p, several ? i + 1 : null, showWeight, showMaking));
  const budget = MAX_DM_BYTES - bytes(header) - bytes(footer);

  const shown: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const remaining = lines.length - i - 1;
    const moreNote = remaining > 0 ? `\n+${remaining} more: reply MORE` : "";
    const candidate = [...shown, lines[i]].join("\n");
    if (bytes(candidate + moreNote) > budget && shown.length > 0) break;
    shown.push(lines[i]);
  }
  const hidden = lines.length - shown.length;
  const body = shown.join("\n") + (hidden > 0 ? `\n+${hidden} more: reply MORE` : "");

  return header + body + footer;
}

/** One product as a single line: "1) Necklace | Purity: 22K | Weight: 30.9g | Price: ₹5,08,604". */
function buildProductLine(p: Product, num: number | null, showWeight: boolean, showMaking: boolean): string {
  const parts: string[] = [];
  const label = p.label || p.name;
  parts.push(num != null ? `${num}) ${label}` : label);
  if (p.purity) parts.push(`Purity: ${p.purity}`);
  if (showWeight && p.weight_grams) parts.push(`Weight: ${Number(p.weight_grams)}g`);

  const price = productPrice(p);
  parts.push(`Price: ${price != null ? rupees(price) : "price on request"}`);
  if (p.is_combo) parts.push("(full set)");
  if (showMaking && Number(p.making_charges_percent) > 0) parts.push(`Making: ${Number(p.making_charges_percent)}%`);

  return parts.join(" | ");
}

/** Full details of one product, for a DM follow-up ("2", "details"). */
export function buildProductDetailReply(p: Product, showWeight: boolean, showMaking: boolean): string {
  const price = productPrice(p);
  const lines = [
    `📦 ${p.label || p.name}`,
    p.purity ? `✨ Purity: ${p.purity}` : "✨ Purity: on request",
  ];
  if (showWeight) lines.push(p.weight_grams ? `⚖️ Weight: ${Number(p.weight_grams)}g` : "⚖️ Weight: on request");
  lines.push(price != null ? `💰 Price: ${rupees(price)}` : "💰 Price: on request");
  if (p.description) lines.push(`📝 ${String(p.description).slice(0, 200)}`);
  if (showMaking && Number(p.making_charges_percent) > 0) lines.push(`🔨 Making: ${Number(p.making_charges_percent)}%`);
  if (Number(p.stone_value) > 0) lines.push(`💎 Stone: ${rupees(Number(p.stone_value))}`);
  if (Number(p.diamond_value) > 0) lines.push(`💍 Diamond: ${rupees(Number(p.diamond_value))}`);
  if (Number(p.polki_value) > 0) lines.push(`✨ Polki: ${rupees(Number(p.polki_value))}`);
  if (p.is_combo) lines.unshift("💎 COMBO SET PRICE");
  return lines.join("\n");
}

/** Compact list for "all" or a page of "more". */
export function buildCompactList(products: Product[], startNum: number, showWeight: boolean, showMaking: boolean): string {
  return products.map((p, i) => buildProductLine(p, startNum + i, showWeight, showMaking)).join("\n");
}

async function getConfigBool(key: string, defaultVal: boolean): Promise<boolean> {
  try {
    const { data } = await supabaseAdmin.from("admin_config").select("value").eq("key", key).maybeSingle();
    if (!data?.value) return defaultVal;
    return String(data.value).replace(/^"|"$/g, "") === "true";
  } catch {
    return defaultVal;
  }
}

/**
 * Has this commenter already had the automatic DM for this reel in the last 24 hours?
 * Keyed on the comment's sender ID (the same ID the comment rows are stored under).
 */
export async function checkCommentCooldown(senderId: string, reelCode: string): Promise<boolean> {
  try {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabaseAdmin
      .from("conversations")
      .select("id")
      .eq("platform", "instagram_comment")
      .eq("sender_id", senderId)
      .eq("status", "ai_answered")
      .ilike("instagram_post_link", `%${reelCode}%`)
      .gte("created_at", cutoff)
      .limit(1);
    if (error) {
      console.error("Comment cooldown check failed:", error.message);
      return false;
    }
    return (data?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Gold rates from metal_prices (24K, 22K, 18K) with the update time in IST. */
export async function buildGoldRateReply(): Promise<string> {
  const { data } = await supabaseAdmin
    .from("metal_prices")
    .select("karat_label, price_per_gram, updated_at")
    .in("karat_label", ["24K", "22K", "18K"]);

  if (!data?.length) return "Sat Shri Akal Ji 🙏 Our team will share today's gold rate with you shortly.";

  const order = ["24K", "22K", "18K"];
  const rows = [...data].sort((a, b) => order.indexOf(a.karat_label) - order.indexOf(b.karat_label));
  const lines = rows.map((r) => `${r.karat_label}: ${rupees(Number(r.price_per_gram))}/gm`);

  const latest = Math.max(...rows.map((r) => new Date(r.updated_at).getTime()).filter(Number.isFinite));
  const updated = Number.isFinite(latest)
    ? new Date(latest).toLocaleString("en-IN", { timeZone: IST, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "recently";
  const stale = Number.isFinite(latest) && Date.now() - latest > RATES_STALE_HOURS * 60 * 60 * 1000;

  return [
    `Sat Shri Akal Ji 🙏 Gold rates (updated ${updated} IST):`,
    ...lines,
    ...(stale ? ["", "Rates change daily — our team will confirm today's rate."] : []),
    "",
    "Send the reel link or comment under a reel for a design's price.",
  ].join("\n");
}

/** Shop address, hours and phone from company_info. */
export async function buildStoreInfoReply(): Promise<string> {
  const { data } = await supabaseAdmin
    .from("company_info")
    .select("info_key, info_value")
    .in("info_key", ["address", "working_hours", "hours", "phone"]);

  const info: Record<string, string> = {};
  data?.forEach((r) => { info[r.info_key] = r.info_value; });

  const address = info.address;
  const hours = info.working_hours ?? info.hours;
  const lines = ["Sat Shri Akal Ji 🙏"];
  lines.push(address ? `📍 ${address}` : "📍 Our team will share the address shortly.");
  if (hours) lines.push(`🕐 ${hours}`);
  if (info.phone) lines.push(`📞 ${info.phone}`);
  lines.push("", "Reply with any questions!");
  return lines.join("\n");
}
