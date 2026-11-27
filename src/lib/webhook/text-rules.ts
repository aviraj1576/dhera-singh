// src/lib/webhook/text-rules.ts
// Pure text rules for the Instagram bot (no I/O, no imports), so they can be unit-tested directly.
// Every customer-facing decision that is made from message text alone lives here.

/** Lower-case, strip punctuation at the ends and collapse whitespace. */
function normalise(text: string): string {
  return (text ?? "")
    .toLowerCase()
    .replace(/[.!?,।;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Comments
// ─────────────────────────────────────────────────────────────────────────────

const COMMENT_INTENT_PATTERNS: RegExp[] = [
  /\b(price|prices|prise|prce|pp|kimat|keemat|kimmat|rate|rates|kitna|kitne|kinna|kinne|how much|bhaav|bhav|cost|daam|dam|mull|amount|paisa|rupee|rupees|charges|making)\b/,
  /\b(weight|wt|wajan|vajan|wazan|gram|grams|gm|gms)\b/,
  /\b(purity|karat|carat|kt|14k|16k|18k|22k|24k|hallmark|hallmarked)\b/,
  /\b(detail|details|info|information|sab kuch|full details|poori|puri|poora|sab batao|jankari)\b/,
  /\b(available|availability|stock|dm|inbox|interested|chahiye|chaida|order|buy)\b/,
  /^(what|how|why|when|where|who|which|kya|ki)\b/,
];

/** Letters, digits, "?" or "₹": anything else (emoji, "!!!", bare tags) is not a real comment. */
const HAS_CONTENT = /[\p{L}\p{N}?₹]/u;

/** Remove @mentions so "@friend" tags alone never look like a question. */
function stripMentions(text: string): string {
  return text.replace(/@[\w.]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Should this comment get the automatic DM? `all` replies to every comment with real text;
 * `intent` only to comments that look like a question about the piece. Case-insensitive:
 * phone keyboards capitalise the first letter ("Pp", "Price", "Weight").
 */
export function shouldReplyToComment(text: string, mode: "all" | "intent"): boolean {
  const t = stripMentions(text ?? "").toLowerCase();
  if (!HAS_CONTENT.test(t)) return false;
  if (mode === "all") return true;
  if (t === "p" || t.includes("?") || t.includes("₹")) return true;
  return COMMENT_INTENT_PATTERNS.some((p) => p.test(t));
}

/** Skip comments with no letters or digits at all (emoji only, punctuation, bare @mentions). */
export function shouldSkipComment(text: string): boolean {
  return !HAS_CONTENT.test(stripMentions(text ?? ""));
}

/** Shortcode from an Instagram permalink or link (/p/, /reel/, /reels/, /tv/). */
export function extractReelCode(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(/instagr(?:am\.com|\.am)\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  return match?.[1] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// DM product selection ("2", "#2", "2nd", "dusra", "all", "more")
// ─────────────────────────────────────────────────────────────────────────────

export type ProductSelection = { type: "number"; value: number } | { type: "all" } | { type: "more" };

const ORDINAL_WORDS: Record<string, number> = {
  first: 0, pehla: 0, pehli: 0, pahla: 0, pehle: 0,
  second: 1, dusra: 1, doosra: 1, dusri: 1, duja: 1, dooja: 1,
  third: 2, teesra: 2, tisra: 2, teesri: 2, tija: 2, teeja: 2,
  fourth: 3, chautha: 3, chotha: 3, chauthi: 3,
  fifth: 4, paanchwa: 4, panjva: 4, panjvan: 4,
};

/**
 * A product pick, only when the WHOLE message is the pick. A number inside a longer message
 * (a phone number, "22k", "price of 2 grams") is never a selection.
 */
export function parseProductSelection(text: string): ProductSelection | null {
  const t = normalise(text);
  if (!t) return null;

  if (["all", "sab", "saare", "sare", "sab dikhao", "all products", "all designs"].includes(t)) return { type: "all" };
  if (["more", "hor", "aur", "next", "more please", "show more"].includes(t)) return { type: "more" };

  const num = t.match(/^(?:#|no\s*|number\s*|num\s*|option\s*|design\s*|item\s*)?(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:one|wala|wali|vala|vali|number|no))?$/);
  if (num) {
    const n = parseInt(num[1], 10);
    return n >= 1 ? { type: "number", value: n - 1 } : null;
  }

  const word = t.replace(/\s+(one|wala|wali|vala|vali|design|piece)$/, "");
  if (word in ORDINAL_WORDS) return { type: "number", value: ORDINAL_WORDS[word] };
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// DELETE / STOP keywords (whole message only, so "I deleted the link" never wipes data)
// ─────────────────────────────────────────────────────────────────────────────

const DELETE_PHRASES = new Set([
  "delete", "delete my data", "delete my details", "delete data", "remove my data", "remove my details",
  "हटाओ", "मेरा डेटा हटाओ", "डेटा हटाओ", "ਹਟਾਓ", "ਮੇਰਾ ਡੇਟਾ ਹਟਾਓ", "ਡੇਟਾ ਹਟਾਓ",
]);
const STOP_PHRASES = new Set([
  "stop", "unsubscribe", "stop messages", "stop messaging", "बंद करो", "ਬੰਦ ਕਰੋ",
]);

export function processControlKeywords(text: string): { isDelete: boolean; isStop: boolean } {
  const t = normalise(text);
  return { isDelete: DELETE_PHRASES.has(t), isStop: STOP_PHRASES.has(t) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Phone numbers
// ─────────────────────────────────────────────────────────────────────────────

const PHONE_CANDIDATE = /\+?\d[\d\s\-().]{6,20}\d/g;

/** Normalise one digit run to E.164, or null if it isn't a plausible mobile number. */
function toE164(raw: string): string | null {
  const plus = raw.trim().startsWith("+");
  const digits = raw.replace(/\D/g, "");
  if (digits.length > 15) return null;
  if (digits.length === 10 && /^[6-9]/.test(digits)) return `+91${digits}`;
  if (digits.length === 11 && /^0[6-9]/.test(digits)) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && /^91[6-9]/.test(digits)) return `+${digits}`;
  if (plus && digits.length >= 8) return `+${digits}`;
  return null;
}

/** One phone number as typed in a contact list ("98765 43210", "+91-98765-43210") → E.164, or null. */
export function normalisePhone(raw: string): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || /[a-z]/i.test(trimmed)) return null;
  return toE164(trimmed);
}

/**
 * Find a phone number anywhere in a message: Indian mobiles (optional +91 / 91 / 0, spaces or
 * hyphens allowed, 10 digits starting 6-9) and international numbers written with "+".
 */
export function extractPhone(text: string): { e164: string; raw: string } | null {
  for (const match of (text ?? "").matchAll(PHONE_CANDIDATE)) {
    const e164 = toE164(match[0]);
    if (e164) return { e164, raw: match[0].trim() };
  }
  return null;
}

/** Replace every phone number with "[phone shared]" (chat logs and Claude never see numbers). */
export function redactPhone(text: string): string {
  return (text ?? "").replace(PHONE_CANDIDATE, (m) => (toE164(m) ? "[phone shared]" : m));
}

// ─────────────────────────────────────────────────────────────────────────────
// Names and refusals
// ─────────────────────────────────────────────────────────────────────────────

const NOT_A_NAME = new Set([
  "hi", "hii", "hello", "hey", "helo", "ok", "okay", "yes", "yeah", "haan", "han", "haanji", "hanji", "hnji", "ji",
  "no", "nahi", "thanks", "thank you", "ty", "price", "rate", "weight", "purity", "details", "detail", "all", "more",
  "sab", "hor", "aur", "pp", "number", "mobile", "phone", "call", "call me", "sat sri akal", "ssa", "waheguru",
  "delete", "stop", "later", "sure", "fine", "good", "nice", "wow",
]);
const NAME_RE = /^[\p{L}][\p{L}\p{M}\s.'-]{1,39}$/u;

function cleanName(candidate: string): string | null {
  const name = candidate
    .replace(/[,.!?।]+/g, " ")
    .replace(/\s+(hai|he|ji|है|ਹੈ|ਜੀ|जी)$/iu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!NAME_RE.test(name)) return null;
  if (name.split(" ").length > 4) return null;
  if (NOT_A_NAME.has(name.toLowerCase())) return null;
  if (/\b(price|rate|weight|purity|detail|details|gram|karat|reel|link|available|kitna|kinna)\b/i.test(name)) return null;
  return name;
}

/**
 * A name from a reply to "May I know your name?". Accepts a bare name or "my name is ...",
 * "mera naam ... hai", "ਮੇਰਾ ਨਾਮ ... ਹੈ", "मेरा नाम ... है". Phone numbers are ignored.
 */
export function extractName(text: string): string | null {
  const withoutPhone = (text ?? "").replace(PHONE_CANDIDATE, (m) => (toE164(m) ? " " : m));
  const t = withoutPhone
    .replace(/\b(my|mobile|phone|contact)\s*(number|no)\b.*$/i, " ")
    .replace(/\b(number|mobile|phone|contact|no)\s*(is|hai)?\s*:?\s*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!t || t.includes("?")) return null;

  const prefixed = t.match(/^(?:my name is|my name's|name is|i am|i'm|this is|mera naam|mera nam|ਮੇਰਾ ਨਾਮ|मेरा नाम)\s+(.+)$/iu);
  return cleanName(prefixed ? prefixed[1] : t);
}

const REFUSALS = new Set([
  "no", "nahi", "nahin", "nai", "na", "nah", "nope", "no thanks", "no thank you", "no ji", "nahi ji", "later",
  "not now", "baad mein", "baad me", "baad vich", "not interested", "dont want", "don't want",
  "नहीं", "बाद में", "ਨਹੀਂ", "ਨਹੀਂ ਜੀ", "ਬਾਅਦ ਵਿੱਚ",
]);

/** The customer declines to share their number (whole-message match only). */
export function isRefusal(text: string): boolean {
  return REFUSALS.has(normalise(text));
}
