// src/lib/whatsapp/client.ts
// WhatsApp Cloud API calls (server only). Token in the Authorization header, never the URL.
//
// Environment:
//   WHATSAPP_ACCESS_TOKEN         System User token with whatsapp_business_messaging + whatsapp_business_management
//   WHATSAPP_PHONE_NUMBER_ID      the sending number's ID (WhatsApp Manager > Phone numbers, or API Setup)
//   WHATSAPP_BUSINESS_ACCOUNT_ID  the WABA ID (templates live here)
//   META_APP_ID                   app ID, only for uploading template sample images
import type { MetaTemplate } from "./templates";

const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v25.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

export interface WaError {
  code: number;
  subcode?: number;
  message: string;
  details?: string;
}

export interface WaResult<T> {
  data?: T;
  error?: WaError;
}

export function whatsappConfig() {
  const cfg = {
    token: process.env.WHATSAPP_ACCESS_TOKEN ?? "",
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
    wabaId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID ?? "",
    appId: process.env.META_APP_ID ?? "",
  };
  const missing = [
    !cfg.token && "WHATSAPP_ACCESS_TOKEN",
    !cfg.phoneNumberId && "WHATSAPP_PHONE_NUMBER_ID",
    !cfg.wabaId && "WHATSAPP_BUSINESS_ACCOUNT_ID",
  ].filter(Boolean) as string[];
  return { ...cfg, missing, ready: missing.length === 0 };
}

async function waRequest<T>(path: string, init: RequestInit = {}): Promise<WaResult<T>> {
  const { token } = whatsappConfig();
  if (!token) return { error: { code: -1, message: "WHATSAPP_ACCESS_TOKEN is not set" } };

  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json");

  try {
    const res = await fetch(`${GRAPH}${path}`, { ...init, headers });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.error) {
      const e = json.error ?? {};
      return {
        error: {
          code: e.code ?? res.status,
          subcode: e.error_subcode,
          message: e.error_user_msg || e.message || `HTTP ${res.status}`,
          details: e.error_data?.details,
        },
      };
    }
    return { data: json as T };
  } catch (e) {
    return { error: { code: -1, message: e instanceof Error ? e.message : "Network error" } };
  }
}

// ── Templates ────────────────────────────────────────────────────────────────

const TEMPLATE_FIELDS = "id,name,language,category,status,components,parameter_format,rejected_reason,quality_score";

export async function listTemplates(): Promise<WaResult<MetaTemplate[]>> {
  const { wabaId } = whatsappConfig();
  const all: MetaTemplate[] = [];
  let after: string | undefined;
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ fields: TEMPLATE_FIELDS, limit: "100", ...(after ? { after } : {}) });
    const res = await waRequest<{ data: MetaTemplate[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      `/${wabaId}/message_templates?${qs}`
    );
    if (res.error) return { error: res.error };
    all.push(...(res.data?.data ?? []));
    after = res.data?.paging?.next ? res.data.paging.cursors?.after : undefined;
    if (!after) break;
  }
  return { data: all };
}

export async function createTemplate(payload: Record<string, unknown>): Promise<WaResult<{ id: string; status: string; category: string }>> {
  const { wabaId } = whatsappConfig();
  return waRequest(`/${wabaId}/message_templates`, { method: "POST", body: JSON.stringify(payload) });
}

/** Deletes every language of a template name (or one language with its template ID). */
export async function deleteTemplate(name: string, templateId?: string): Promise<WaResult<{ success: boolean }>> {
  const { wabaId } = whatsappConfig();
  const qs = new URLSearchParams({ name, ...(templateId ? { hsm_id: templateId } : {}) });
  return waRequest(`/${wabaId}/message_templates?${qs}`, { method: "DELETE" });
}

// ── Messages ─────────────────────────────────────────────────────────────────

export async function sendTemplateMessage(
  toE164: string,
  template: { name: string; language: string; components: Record<string, unknown>[] }
): Promise<WaResult<{ messages: { id: string; message_status?: string }[]; contacts?: { wa_id: string }[] }>> {
  const { phoneNumberId } = whatsappConfig();
  return waRequest(`/${phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toE164,
      type: "template",
      template: {
        name: template.name,
        language: { code: template.language },
        ...(template.components.length ? { components: template.components } : {}),
      },
    }),
  });
}

/** Free-form text: only allowed within 24 hours of the customer's last message to us. */
export async function sendTextMessage(toE164: string, text: string): Promise<WaResult<{ messages: { id: string }[] }>> {
  const { phoneNumberId } = whatsappConfig();
  return waRequest(`/${phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to: toE164, type: "text", text: { body: text } }),
  });
}

// ── Media ────────────────────────────────────────────────────────────────────

/** Upload an image to send in messages. The returned media ID is valid for 30 days. */
export async function uploadMediaForSending(bytes: ArrayBuffer, mime: string, fileName: string): Promise<WaResult<{ id: string }>> {
  const { phoneNumberId } = whatsappConfig();
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([bytes], { type: mime }), fileName);
  return waRequest(`/${phoneNumberId}/media`, { method: "POST", body: form });
}

/**
 * Upload a sample image for a template's image header (Resumable Upload API). Returns the
 * header_handle Meta reviews with the template. Needs META_APP_ID.
 */
export async function uploadTemplateSample(bytes: ArrayBuffer, mime: string, fileName: string): Promise<WaResult<{ handle: string }>> {
  const { appId, token } = whatsappConfig();
  if (!appId) return { error: { code: -1, message: "META_APP_ID is not set (needed to upload template images)" } };

  const qs = new URLSearchParams({ file_name: fileName, file_length: String(bytes.byteLength), file_type: mime });
  const session = await waRequest<{ id: string }>(`/${appId}/uploads?${qs}`, { method: "POST" });
  if (session.error || !session.data?.id) return { error: session.error ?? { code: -1, message: "Upload session failed" } };

  try {
    const res = await fetch(`${GRAPH}/${session.data.id}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, file_offset: "0" },
      body: bytes,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.h) {
      return { error: { code: json.error?.code ?? res.status, message: json.error?.message ?? "Image upload failed" } };
    }
    return { data: { handle: json.h as string } };
  } catch (e) {
    return { error: { code: -1, message: e instanceof Error ? e.message : "Network error" } };
  }
}

// ── Account ──────────────────────────────────────────────────────────────────

export interface PhoneNumberInfo {
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  status?: string;
  name_status?: string;
  whatsapp_business_manager_messaging_limit?: string;
}

export async function getPhoneNumberInfo(): Promise<WaResult<PhoneNumberInfo>> {
  const { phoneNumberId } = whatsappConfig();
  return waRequest(
    `/${phoneNumberId}?fields=display_phone_number,verified_name,quality_rating,status,name_status,whatsapp_business_manager_messaging_limit`
  );
}

export async function getSubscribedApps(): Promise<WaResult<{ data: { whatsapp_business_api_data?: { name?: string; id?: string } }[] }>> {
  const { wabaId } = whatsappConfig();
  return waRequest(`/${wabaId}/subscribed_apps`);
}

/** Subscribe this app to the WABA's webhooks (delivery statuses and replies). */
export async function subscribeApp(): Promise<WaResult<{ success: boolean }>> {
  const { wabaId } = whatsappConfig();
  return waRequest(`/${wabaId}/subscribed_apps`, { method: "POST" });
}
