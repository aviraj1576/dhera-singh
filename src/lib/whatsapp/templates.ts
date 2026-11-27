// src/lib/whatsapp/templates.ts
// Pure helpers for WhatsApp message templates (no I/O): validate a template draft against Meta's
// limits, build the create request, and build the per-contact send components for a broadcast.
// Safe to import from client components.

export type TemplateCategory = "MARKETING" | "UTILITY";

export type ButtonDraft =
  | { type: "QUICK_REPLY"; text: string }
  | { type: "URL"; text: string; url: string }
  | { type: "PHONE_NUMBER"; text: string; phone_number: string };

export type HeaderDraft =
  | { format: "NONE" }
  | { format: "TEXT"; text: string }
  | { format: "IMAGE"; handle: string };

export interface TemplateDraft {
  name: string;
  language: string;
  category: TemplateCategory;
  header: HeaderDraft;
  body: string;
  footer: string;
  buttons: ButtonDraft[];
  /** Example value for every {{param}} in the header and body (Meta reviews these). */
  examples: Record<string, string>;
}

/** A template as Meta returns it from GET /{WABA_ID}/message_templates. */
export interface MetaTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  parameter_format?: string;
  rejected_reason?: string;
  quality_score?: { score?: string } | null;
  components: MetaComponent[];
}

export interface MetaComponent {
  type: string; // HEADER | BODY | FOOTER | BUTTONS
  format?: string; // HEADER: TEXT | IMAGE | VIDEO | DOCUMENT | LOCATION
  text?: string;
  buttons?: { type: string; text: string; url?: string; phone_number?: string; example?: string[] }[];
}

export const TEMPLATE_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "en_US", label: "English (US)" },
  { code: "en_GB", label: "English (UK)" },
  { code: "hi", label: "Hindi" },
  { code: "pa", label: "Punjabi" },
] as const;

export const LIMITS = {
  name: 512,
  headerText: 60,
  body: 1024,
  footer: 60,
  buttonText: 25,
  url: 2000,
  phone: 20,
  buttons: 10,
  urlButtons: 2,
  phoneButtons: 1,
} as const;

const PARAM_RE = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** Parameter names in order of first appearance: "Hi {{name}}, {{offer}}" → ["name", "offer"]. */
export function extractParams(text: string | undefined): string[] {
  const seen: string[] = [];
  for (const m of (text ?? "").matchAll(PARAM_RE)) if (!seen.includes(m[1])) seen.push(m[1]);
  return seen;
}

/** "Diwali Offer 2026!" → "diwali_offer_2026" (Meta allows lowercase letters, digits and underscores). */
export function slugifyTemplateName(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, LIMITS.name);
}

/** Meta rejects quick replies mixed between other buttons, so keep them together, first. */
export function orderButtons(buttons: ButtonDraft[]): ButtonDraft[] {
  return [...buttons.filter((b) => b.type === "QUICK_REPLY"), ...buttons.filter((b) => b.type !== "QUICK_REPLY")];
}

const chars = (s: string) => [...s].length;

export function validateTemplateDraft(d: TemplateDraft): { ok: true } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });

  if (!/^[a-z0-9_]+$/.test(d.name) || chars(d.name) > LIMITS.name)
    return fail("Template name: lowercase letters, numbers and underscores only (e.g. diwali_offer_2026).");
  if (!TEMPLATE_LANGUAGES.some((l) => l.code === d.language)) return fail("Choose a language.");
  if (d.category !== "MARKETING" && d.category !== "UTILITY") return fail("Choose a category.");

  const body = d.body.trim();
  if (!body) return fail("The message body can't be empty.");
  if (chars(body) > LIMITS.body) return fail(`The message body can be at most ${LIMITS.body} characters.`);

  const bodyParams = extractParams(body);
  for (const p of bodyParams) {
    if (!/^[a-z][a-z0-9_]*$/.test(p)) return fail(`Variable {{${p}}}: use lowercase letters, numbers and underscores, starting with a letter.`);
  }
  // Meta rejects bodies that start or end with a variable, or have two variables side by side
  if (/^\{\{[^}]+\}\}/.test(body) || /\{\{[^}]+\}\}[.!?\s]*$/.test(body))
    return fail("The message can't start or end with a variable. Add some words before and after it.");
  if (/\}\}\s*\{\{/.test(body)) return fail("Two variables can't be next to each other. Put some words between them.");

  if (d.header.format === "TEXT") {
    const t = d.header.text.trim();
    if (!t) return fail("Header text can't be empty (or choose no header).");
    if (chars(t) > LIMITS.headerText) return fail(`Header text can be at most ${LIMITS.headerText} characters.`);
    if (extractParams(t).length > 1) return fail("The header can have at most one variable.");
    if (/[*_~`]/.test(t)) return fail("Header text can't use formatting characters (* _ ~ `).");
  }
  if (d.header.format === "IMAGE" && !d.header.handle) return fail("Upload a sample image for the image header.");

  if (d.footer.trim()) {
    if (chars(d.footer.trim()) > LIMITS.footer) return fail(`The footer can be at most ${LIMITS.footer} characters.`);
    if (extractParams(d.footer).length) return fail("The footer can't contain variables.");
  }

  const headerParams = d.header.format === "TEXT" ? extractParams(d.header.text) : [];
  for (const p of [...headerParams, ...bodyParams]) {
    if (!d.examples[p]?.trim()) return fail(`Give an example value for {{${p}}} (Meta reviews it).`);
  }

  if (d.buttons.length > LIMITS.buttons) return fail(`At most ${LIMITS.buttons} buttons.`);
  if (d.buttons.filter((b) => b.type === "URL").length > LIMITS.urlButtons) return fail(`At most ${LIMITS.urlButtons} website buttons.`);
  if (d.buttons.filter((b) => b.type === "PHONE_NUMBER").length > LIMITS.phoneButtons) return fail("At most 1 call button.");
  for (const b of d.buttons) {
    if (!b.text.trim()) return fail("Every button needs a label.");
    if (chars(b.text.trim()) > LIMITS.buttonText) return fail(`Button labels can be at most ${LIMITS.buttonText} characters ("${b.text}").`);
    if (b.type === "URL") {
      if (!/^https?:\/\/[^\s]+\.[^\s]+$/i.test(b.url.trim()) || chars(b.url) > LIMITS.url) return fail(`"${b.text}": enter a full website address starting with https://`);
      if (extractParams(b.url).length) return fail("Website buttons with variables aren't supported here; use a fixed link.");
    }
    if (b.type === "PHONE_NUMBER") {
      const digits = b.phone_number.replace(/[^\d+]/g, "");
      if (!/^\+\d{8,15}$/.test(digits)) return fail(`"${b.text}": enter the phone number with country code, e.g. +91 98762 97973`);
    }
  }
  const labels = d.buttons.map((b) => b.text.trim().toLowerCase());
  if (new Set(labels).size !== labels.length) return fail("Two buttons have the same label.");

  return { ok: true };
}

/** The POST /{WABA_ID}/message_templates body for a validated draft (named parameters). */
export function buildCreatePayload(d: TemplateDraft): Record<string, unknown> {
  const components: Record<string, unknown>[] = [];

  if (d.header.format === "TEXT") {
    const text = d.header.text.trim();
    const params = extractParams(text);
    components.push({
      type: "HEADER",
      format: "TEXT",
      text,
      ...(params.length ? { example: { header_text_named_params: params.map((p) => ({ param_name: p, example: d.examples[p].trim() })) } } : {}),
    });
  } else if (d.header.format === "IMAGE") {
    components.push({ type: "HEADER", format: "IMAGE", example: { header_handle: [d.header.handle] } });
  }

  const body = d.body.trim();
  const bodyParams = extractParams(body);
  components.push({
    type: "BODY",
    text: body,
    ...(bodyParams.length ? { example: { body_text_named_params: bodyParams.map((p) => ({ param_name: p, example: d.examples[p].trim() })) } } : {}),
  });

  if (d.footer.trim()) components.push({ type: "FOOTER", text: d.footer.trim() });

  if (d.buttons.length) {
    components.push({
      type: "BUTTONS",
      buttons: orderButtons(d.buttons).map((b) =>
        b.type === "QUICK_REPLY"
          ? { type: "QUICK_REPLY", text: b.text.trim() }
          : b.type === "URL"
            ? { type: "URL", text: b.text.trim(), url: b.url.trim() }
            : { type: "PHONE_NUMBER", text: b.text.trim(), phone_number: b.phone_number.replace(/[^\d+]/g, "") }
      ),
    });
  }

  return {
    name: d.name,
    language: d.language,
    category: d.category,
    parameter_format: "named",
    components,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Sending
// ─────────────────────────────────────────────────────────────────────────────

/** Where a template variable's value comes from for each contact. */
export type ParamSource =
  | { source: "contact_name"; fallback: string }
  | { source: "contact_first_name"; fallback: string }
  | { source: "static"; value: string };

export interface TemplateShape {
  headerFormat: string; // NONE | TEXT | IMAGE | VIDEO | DOCUMENT | LOCATION
  headerParams: string[];
  bodyParams: string[];
  /** Website buttons whose link ends with a variable; their value is set per campaign. */
  dynamicUrlButtons: { index: number; text: string; param: string }[];
  named: boolean;
}

export function templateShape(t: Pick<MetaTemplate, "components" | "parameter_format">): TemplateShape {
  const header = t.components.find((c) => c.type.toUpperCase() === "HEADER");
  const body = t.components.find((c) => c.type.toUpperCase() === "BODY");
  const buttons = t.components.find((c) => c.type.toUpperCase() === "BUTTONS")?.buttons ?? [];
  const headerFormat = header?.format?.toUpperCase() ?? "NONE";
  const bodyParams = extractParams(body?.text);
  const headerParams = headerFormat === "TEXT" ? extractParams(header?.text) : [];
  const named =
    (t.parameter_format ?? "").toLowerCase() === "named" ||
    [...bodyParams, ...headerParams].some((p) => !/^\d+$/.test(p));
  return {
    headerFormat,
    headerParams,
    bodyParams,
    dynamicUrlButtons: buttons
      .map((b, index) => ({ b, index }))
      .filter(({ b }) => b.type.toUpperCase() === "URL" && extractParams(b.url).length > 0)
      .map(({ b, index }) => ({ index, text: b.text, param: extractParams(b.url)[0] })),
    named,
  };
}

/** Meta rejects parameter text with newlines, tabs or more than 4 spaces in a row. */
function cleanParam(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim();
}

export function resolveParam(src: ParamSource | undefined, contactName: string | null | undefined): string {
  if (!src) return "";
  if (src.source === "static") return cleanParam(src.value);
  const name = cleanParam(contactName ?? "");
  if (!name) return cleanParam(src.fallback);
  return src.source === "contact_first_name" ? name.split(" ")[0] : name;
}

/** Fill a template's text with values, for previews: "Hi {{name}}" + {name: "Rahul"} → "Hi Rahul". */
export function fillText(text: string | undefined, values: Record<string, string>): string {
  return (text ?? "").replace(PARAM_RE, (_, p: string) => values[p] || `{{${p}}}`);
}

/**
 * Template components for one recipient. `mapping` keys are parameter names, plus
 * "button_<index>" for dynamic website buttons.
 */
export function buildSendComponents(
  t: Pick<MetaTemplate, "components" | "parameter_format">,
  mapping: Record<string, ParamSource>,
  contactName: string | null | undefined,
  headerMediaId?: string | null
): Record<string, unknown>[] {
  const shape = templateShape(t);
  const param = (p: string) => ({
    type: "text",
    ...(shape.named ? { parameter_name: p } : {}),
    text: resolveParam(mapping[p], contactName),
  });
  const components: Record<string, unknown>[] = [];

  if (shape.headerFormat === "IMAGE" && headerMediaId) {
    components.push({ type: "header", parameters: [{ type: "image", image: { id: headerMediaId } }] });
  } else if (shape.headerFormat === "TEXT" && shape.headerParams.length) {
    components.push({ type: "header", parameters: shape.headerParams.map(param) });
  }

  if (shape.bodyParams.length) {
    const ordered = shape.named ? shape.bodyParams : [...shape.bodyParams].sort((a, b) => Number(a) - Number(b));
    components.push({ type: "body", parameters: ordered.map(param) });
  }

  for (const b of shape.dynamicUrlButtons) {
    components.push({
      type: "button",
      sub_type: "url",
      index: String(b.index),
      parameters: [{
        type: "text",
        ...(shape.named ? { parameter_name: b.param } : {}),
        text: encodeURIComponent(resolveParam(mapping[`button_${b.index}`], contactName)),
      }],
    });
  }

  return components;
}

/** Every value a campaign must provide before it can be sent; returns the first problem or null. */
export function checkMapping(shape: TemplateShape, mapping: Record<string, ParamSource>, headerMediaId?: string | null): string | null {
  if (["VIDEO", "DOCUMENT", "LOCATION"].includes(shape.headerFormat))
    return `Templates with a ${shape.headerFormat.toLowerCase()} header aren't supported yet. Use one with an image, text or no header.`;
  if (shape.headerFormat === "IMAGE" && !headerMediaId) return "Upload the image to send in the header.";
  for (const p of [...shape.headerParams, ...shape.bodyParams]) {
    const m = mapping[p];
    if (!m) return `Choose a value for {{${p}}}.`;
    if (m.source === "static" && !m.value.trim()) return `Enter the text for {{${p}}}.`;
    if (m.source !== "static" && !m.fallback.trim()) return `Enter a fallback for {{${p}}} (used when a contact has no name).`;
  }
  for (const b of shape.dynamicUrlButtons) {
    const m = mapping[`button_${b.index}`];
    if (!m || (m.source === "static" && !m.value.trim())) return `Enter the link ending for the "${b.text}" button.`;
  }
  return null;
}

/** Plain-English meaning of the Meta error codes a broadcast can hit. */
export const SEND_ERROR_MEANINGS: Record<number, string> = {
  131026: "Not on WhatsApp, or hasn't accepted WhatsApp's terms",
  131047: "Outside the 24-hour window (needs a template)",
  131049: "Not delivered by Meta to keep marketing healthy (too many marketing messages to this person)",
  131050: "This person stopped marketing messages from the shop",
  130472: "Held back by Meta as part of a marketing experiment",
  130403: "This person blocked the shop",
  132000: "Variable values don't match the template",
  132001: "Template not found in this language or not approved",
  132015: "Template paused by Meta for low quality",
  132016: "Template disabled by Meta",
  131048: "Sending restricted on this number (spam reports)",
  131053: "Image upload problem",
  131056: "Too many messages to this person in a short time",
  130429: "WhatsApp throughput limit reached",
  80007: "WhatsApp account rate limit reached",
  190: "Access token expired or invalid",
};
