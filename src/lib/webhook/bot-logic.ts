// src/lib/webhook/bot-logic.ts
// What the bot does with each normalised Instagram event (comment, DM, ice-breaker tap, echo).
import { supabaseAdmin } from "@/lib/supabase";
import { sendDM, sendPrivateReply, replyToComment, resolveMediaPermalink } from "./graph-client";
import { NormalisedEvent, shouldIgnoreEvent } from "./event-normaliser";
import { checkAndMarkProcessed, checkRateLimit } from "./dedupe";
import { runJewelleryAgent, extractLinkFromMessage, detectAllIntents, normaliseLink, type Intent } from "@/lib/anthropic";
import { saveConversation } from "./conversation-helpers";
import { getReelContext, setReelContext } from "./reel-context";
import { insertBurstMessage, processBurstMessages } from "./burst-buffer";
import { getConversationHistory, formatHistoryForClaude } from "./conversation-history";
import { detectLanguage, getLanguagePrompt } from "./language";
import { storeOutboundMessage, pauseBotForSender, isBotPaused, isBotEnabled } from "./outbound-messages";
import {
  buildFirstCommentDM,
  shouldReplyToComment,
  checkCommentCooldown,
  shouldSkipComment,
  buildProductDetailReply,
  buildCompactList,
  buildGoldRateReply,
  buildStoreInfoReply,
  productPrice,
  type Product,
} from "./phase4-replies";
import {
  upsertLead,
  getLead,
  canAskForContact,
  startContactCapture,
  capturePhone,
  handleCaptureStage,
  redactPhone,
  recordLeadInterest,
  markLeadInterestSelected,
  processControlKeywords,
  executeDelete,
  executeStop,
} from "./lead-capture";
import { parseProductSelection, extractReelCode, type ProductSelection } from "./text-rules";
import { loadIceBreakerQuestions } from "./ice-breakers-store";
import { DEFAULT_ICE_BREAKER_QUESTIONS } from "./ice-breakers";

const PLATFORM = "instagram";

// Backup guard: the shop's own comments are already dropped by account ID (shouldIgnoreEvent).
const BOT_COMMENT_SIGNATURES = [
  "sat shri akal ji",
  "please check your dm",
  "check your dm for the details",
  "details sent to your dm",
];

const COMMENT_RATE_LIMIT = 8;
const DM_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 5 * 60 * 1000;
const PAUSE_HOURS = 12;
const DISCLOSURE = "🤖 Dhera Singh Jewellers' automated assistant\n";

const R = {
  publicCommentReply: "Sat Shri Akal Ji 🙏 Details sent to your DM. Please also check Message Requests.",
  attachment:
    "Sat Shri Akal Ji 🙏 We can't open photos, videos or voice notes here. Please type your question, or send the reel link (or comment under the reel) and we'll send the details right away.",
  storyMention:
    "Thank you so much for the mention ji 🙏💛 For any design's price, send us the reel link or comment under the reel.",
  shareNotFound:
    "Sat Shri Akal Ji 🙏 We couldn't open that post here. Please send the reel link (Share → Copy link) or comment under the reel, and we'll send the details.",
  productNotFound: "Sat Shri Akal Ji 🙏 Our team will check this piece and get back to you shortly!",
  noReelContext: "Please send the reel link or comment under the reel first, ji 🙏",
  reelPrice: "Send the reel link or comment 'price' under the reel for a design's price! 🙏",
  callbackKnown: "Sure ji 🙏 Our team will call you shortly.",
  unknownPostback: "Thanks for reaching out! Our team will assist you shortly. 🙏",
} as const;

const PRODUCT_INTENTS: Intent[] = ["price", "weight", "purity", "details"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────────────────────

async function getConfig(key: string, defaultVal: string): Promise<string> {
  try {
    const { data } = await supabaseAdmin.from("admin_config").select("value").eq("key", key).maybeSingle();
    return data?.value?.replace(/^"|"$/g, "") ?? defaultVal;
  } catch {
    return defaultVal;
  }
}

async function getConfigBool(key: string, defaultVal: boolean): Promise<boolean> {
  return (await getConfig(key, String(defaultVal))) === "true";
}

// ─────────────────────────────────────────────────────────────────────────────
// Sending
// ─────────────────────────────────────────────────────────────────────────────

/** True if the bot hasn't messaged this customer in the last 24 hours. */
async function isFirstBotMessageToday(recipientId: string): Promise<boolean> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin
    .from("outbound_messages")
    .select("message_id")
    .eq("recipient_id", recipientId)
    .in("kind", ["bot", "private_reply"])
    .gte("created_at", cutoff)
    .limit(1);
  if (error) return false;
  return !data?.length;
}

/**
 * Send a bot DM and record its message ID (so its echo isn't mistaken for staff typing).
 * `disclose` prefixes the automated-assistant line on the first bot message in 24 hours.
 */
async function sendBotDM(recipientId: string, text: string, opts: { disclose?: boolean } = {}): Promise<{ ok: boolean; text: string; messageId?: string }> {
  const finalText = opts.disclose && (await isFirstBotMessageToday(recipientId)) ? DISCLOSURE + text : text;
  const res = await sendDM(recipientId, finalText);
  if (res.error) {
    console.error(`❌ DM send failed (code ${res.error.code}${res.error.subcode ? `/${res.error.subcode}` : ""}): ${res.error.message}`);
    return { ok: false, text: finalText };
  }
  if (res.data?.message_id) {
    await storeOutboundMessage({
      message_id: res.data.message_id,
      platform: PLATFORM,
      recipient_id: recipientId,
      kind: "bot",
      created_at: new Date().toISOString(),
    });
  }
  return { ok: true, text: finalText, messageId: res.data?.message_id };
}

/** Send a reply and log the exchange (customer text is always stored phone-redacted). */
async function replyAndLog(
  event: NormalisedEvent,
  reply: string,
  opts: { status?: string; context?: string; postLink?: string | null; disclose?: boolean } = {}
): Promise<boolean> {
  const sent = await sendBotDM(event.senderId, reply, { disclose: opts.disclose ?? true });
  await saveConversation({
    platform: "instagram_dm",
    sender_id: event.senderId,
    post_link: opts.postLink ?? null,
    human_message: redactPhone(event.text) || `[${event.kind}]`,
    ai_response: sent.text,
    status: sent.ok ? opts.status ?? "ai_answered" : "send_failed",
    latency: 0,
    message_id: sent.messageId,
    context: opts.context ?? event.kind,
  });
  return sent.ok;
}

/** Ask for name / number after a helpful answer, within the ask limits. */
async function maybeAskForContact(senderId: string): Promise<void> {
  const question = await startContactCapture(PLATFORM, senderId);
  if (!question) return;
  await sleep(1500);
  await sendBotDM(senderId, question);
}

// ─────────────────────────────────────────────────────────────────────────────
// Products
// ─────────────────────────────────────────────────────────────────────────────

/** All available products for a reel/post link (by shortcode, so /p/ and /reel/ links match). */
async function getProductsForLink(link: string): Promise<Product[]> {
  const code = extractReelCode(link);
  if (code) {
    const { data, error } = await supabaseAdmin
      .from("products")
      .select("*")
      .eq("reel_code", code)
      .eq("is_available", true)
      .order("display_order", { ascending: true })
      .order("created_at", { ascending: true });
    if (error) console.error("Products by reel code error:", error.message);
    if (data?.length) return data as Product[];
  }

  // Fallback for rows saved before reel_code existed
  const variants = normaliseLink(link);
  if (!variants.length) return [];
  const { data, error } = await supabaseAdmin
    .from("products")
    .select("*")
    .in("instagram_link", variants)
    .eq("is_available", true)
    .order("display_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) console.error("Products by link error:", error.message);
  return (data ?? []) as Product[];
}

async function setNeedsHuman(senderId: string): Promise<void> {
  const { error } = await supabaseAdmin
    .from("leads")
    .update({ needs_human: true })
    .eq("platform", PLATFORM)
    .eq("platform_user_id", senderId);
  if (error) console.error("Flag needs_human error:", error.message);
}

async function recordInterests(senderId: string, reelCode: string, products: Product[], source: string): Promise<void> {
  const lead = await getLead(PLATFORM, senderId);
  if (!lead) return;
  for (const p of products) await recordLeadInterest(lead.id, reelCode, p.id, source);
}

// ─────────────────────────────────────────────────────────────────────────────
// Ice breakers: one reply per tap, whichever events Meta sends for it
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Claim the reply for an ice-breaker tap. One tap can arrive as a postback AND as a message with
 * the question text; only the first event in a ~30-60 second window gets a reply.
 */
async function acquireTapLock(senderId: string, payload: string): Promise<boolean> {
  const bucket = Math.floor(Date.now() / 30_000);
  const { data: previous } = await supabaseAdmin
    .from("processed_events")
    .select("event_id")
    .eq("event_id", `tap_${senderId}_${payload}_${bucket - 1}`)
    .limit(1);
  if (previous?.length) return false;
  return !(await checkAndMarkProcessed(`tap_${senderId}_${payload}_${bucket}`));
}

/** If a DM's text is exactly an ice-breaker question, return that ice breaker's payload. */
async function matchIceBreakerText(text: string): Promise<string | null> {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const t = norm(text);
  if (!t) return null;
  let saved = DEFAULT_ICE_BREAKER_QUESTIONS;
  try {
    saved = (await loadIceBreakerQuestions()).questions;
  } catch {
    // fall back to the defaults
  }
  const match = [...saved, ...DEFAULT_ICE_BREAKER_QUESTIONS].find((q) => norm(q.question) === t);
  return match?.payload ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Entry point
// ─────────────────────────────────────────────────────────────────────────────

function entryPointFor(kind: NormalisedEvent["kind"]): string {
  if (kind === "dm_story_reply") return "story_reply";
  if (kind === "dm_story_mention") return "story_mention";
  if (kind === "dm_share") return "share";
  return "dm";
}

export async function processNormalisedEvent(event: NormalisedEvent): Promise<void> {
  // Echoes: something the shop's account sent. Never replied to.
  if (event.kind === "echo") {
    if (await checkAndMarkProcessed(event.eventId)) return;
    await handleEcho(event);
    return;
  }

  if (shouldIgnoreEvent(event)) {
    console.log(`⏭️ Ignoring ${event.kind} ${event.eventId}: sent by the shop's own account`);
    return;
  }

  if (await checkAndMarkProcessed(event.eventId)) {
    console.log(`⏭️ Duplicate event: ${event.eventId}`);
    return;
  }

  const isComment = event.kind === "comment";
  const platformLabel = isComment ? "instagram_comment" : "instagram_dm";

  // Global kill switch: store, send nothing
  if (!(await isBotEnabled())) {
    console.log("🤖 Bot disabled globally — storing event only");
    await saveConversation({
      platform: platformLabel,
      sender_id: event.senderId,
      post_link: null,
      human_message: redactPhone(event.text) || `[${event.kind}]`,
      ai_response: null,
      status: "stored_bot_disabled",
      latency: 0,
      context: event.kind,
    });
    return;
  }

  if (await checkRateLimit(event.senderId, isComment ? "comment" : "dm", isComment ? COMMENT_RATE_LIMIT : DM_RATE_LIMIT, RATE_WINDOW_MS)) {
    return;
  }

  // Staff have this conversation: store only (DELETE still works)
  if (!isComment && (await isBotPaused(event.senderId, PLATFORM))) {
    await upsertLead(PLATFORM, event.senderId, { entryPoint: entryPointFor(event.kind), lastUserMessageAt: new Date() });
    if (processControlKeywords(event.text).isDelete) {
      const reply = await executeDelete(event.senderId, PLATFORM);
      await sendBotDM(event.senderId, reply);
      return;
    }
    console.log(`⏸️ Bot paused for this customer — storing only (${event.eventId})`);
    await saveConversation({
      platform: platformLabel,
      sender_id: event.senderId,
      post_link: null,
      human_message: redactPhone(event.text) || `[${event.kind}]`,
      ai_response: null,
      status: "stored_bot_paused",
      latency: 0,
      context: event.kind,
    });
    return;
  }

  console.log(`📥 Processing ${event.kind} (${event.eventId})`);

  try {
    // Merge rapid DMs (within ~3 s) into one reply. Shared reels are resolved first so the link survives the merge.
    if (event.kind.startsWith("dm_") && event.kind !== "dm_quick_reply") {
      if (event.kind === "dm_share") event.resolvedLink = (await resolveSharedLink(event)) ?? undefined;
      const insertedId = await insertBurstMessage(
        event.senderId,
        "instagram_dm",
        event.text || `[${event.kind}]`,
        event.resolvedLink ?? extractLinkFromMessage(event.text) ?? null
      );
      if (insertedId) {
        const burst = await processBurstMessages(event.senderId, "instagram_dm", insertedId);
        if (!burst) return; // a later message in the burst is handled by the first one
        event.text = burst.combinedText;
        if (burst.combinedLink) event.resolvedLink = burst.combinedLink;
        // An image/share followed by typed text: answer the text
        if (event.text && (event.kind === "dm_attachment" || event.kind === "dm_share")) event.kind = "dm_text";
      }
    }

    switch (event.kind) {
      case "comment":
        await handleComment(event);
        break;
      case "postback":
        await handlePostback(event);
        break;
      case "dm_text":
      case "dm_story_reply":
      case "dm_story_mention":
      case "dm_share":
      case "dm_attachment":
      case "dm_quick_reply":
        await handleDM(event);
        break;
      default:
        console.log(`⏭️ Unhandled event kind: ${event.kind}`);
    }
  } catch (err) {
    console.error(`❌ Error processing ${event.kind} ${event.eventId}:`, err instanceof Error ? err.message : err);
    await saveConversation({
      platform: platformLabel,
      sender_id: event.senderId,
      post_link: null,
      human_message: redactPhone(event.text) || `[${event.kind}]`,
      ai_response: null,
      status: "human_needed",
      latency: 0,
      context: event.kind,
      error_info: err instanceof Error ? err.message : "Unknown error",
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Comments
// ─────────────────────────────────────────────────────────────────────────────

async function handleComment(event: NormalisedEvent): Promise<void> {
  const lowerText = event.text.toLowerCase();
  if (BOT_COMMENT_SIGNATURES.some((sig) => lowerText.includes(sig))) {
    console.log("⏭️ Bot's own comment — ignoring");
    return;
  }

  const save = (status: string, extra: { postLink?: string | null; aiResponse?: string | null; messageId?: string; errorInfo?: string } = {}) =>
    saveConversation({
      platform: "instagram_comment",
      sender_id: event.senderId,
      post_link: extra.postLink ?? null,
      human_message: redactPhone(event.text),
      ai_response: extra.aiResponse ?? null,
      status,
      latency: Date.now() - event.timestamp,
      message_id: extra.messageId,
      context: "comment",
      error_info: extra.errorInfo,
    });

  const postLink = event.mediaId ? await resolveMediaPermalink(event.mediaId) : null;
  if (!postLink) {
    console.log("⏭️ Could not resolve post link");
    await save("human_needed", { errorInfo: "Could not resolve the post link" });
    return;
  }

  const products = await getProductsForLink(postLink);
  if (!products.length) {
    console.log("⏭️ No products for this reel — saving as human_needed");
    await save("human_needed", { postLink, errorInfo: "No products added for this reel" });
    return;
  }

  const reelCode = extractReelCode(postLink) ?? "";
  await upsertLead(PLATFORM, event.senderId, {
    username: event.commentUsername,
    entryPoint: "comment_reel",
    sourceReelCode: reelCode || undefined,
    lastUserMessageAt: new Date(),
  });

  const commentMode = (await getConfig("comment_reply_mode", "intent")) as "all" | "intent";
  if (shouldSkipComment(event.text) || !shouldReplyToComment(event.text, commentMode)) {
    console.log("⏭️ Comment doesn't look like a question — skipping");
    await save("skipped_intent", { postLink });
    return;
  }

  if (reelCode && (await checkCommentCooldown(event.senderId, reelCode))) {
    console.log("⏭️ Already replied to this person on this reel in the last 24h");
    await save("skipped_cooldown", { postLink });
    return;
  }

  // One private reply per comment (Meta allows only one), listing every product on the reel
  const askContact = canAskForContact(await getLead(PLATFORM, event.senderId));
  const dmMessage = await buildFirstCommentDM(products, event.senderId, true, askContact);
  const commentId = event.eventId.replace("ig_comment_", "");
  const privateRes = await sendPrivateReply(commentId, dmMessage);

  if (privateRes.error) {
    // No "check your DM" when there is no DM
    console.error(`❌ Private reply failed (code ${privateRes.error.code}): ${privateRes.error.message}`);
    await save("send_failed", { postLink, errorInfo: `${privateRes.error.code}: ${privateRes.error.message}` });
    return;
  }

  // The customer's messaging ID (IGSID); follow-up DMs arrive from this ID
  const recipientId = privateRes.data?.recipient_id ?? event.senderId;
  if (privateRes.data?.message_id) {
    await storeOutboundMessage({
      message_id: privateRes.data.message_id,
      platform: PLATFORM,
      recipient_id: recipientId,
      kind: "private_reply",
      created_at: new Date().toISOString(),
    });
  }
  if (recipientId !== event.senderId) {
    console.log("ℹ️ Comment author ID differs from messaging ID; linking lead to the messaging ID");
    await upsertLead(PLATFORM, recipientId, {
      username: event.commentUsername,
      entryPoint: "comment_reel",
      sourceReelCode: reelCode || undefined,
      lastUserMessageAt: new Date(),
    });
  }

  await setReelContext({
    platform: PLATFORM,
    senderId: recipientId,
    commentId,
    reelCode,
    productIds: products.map((p) => p.id),
  });
  await recordInterests(recipientId, reelCode, products, "comment_reply");
  if (askContact) await startContactCapture(PLATFORM, recipientId);
  if (products.some((p) => productPrice(p) == null)) await setNeedsHuman(recipientId);

  const publicRes = await replyToComment(commentId, R.publicCommentReply);
  if (publicRes.error) console.error(`⚠️ Public comment reply failed (code ${publicRes.error.code}): ${publicRes.error.message}`);

  await save("ai_answered", {
    postLink,
    aiResponse: `[Comment reply sent] [DM: ${dmMessage}]`,
    messageId: privateRes.data?.message_id,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// DMs
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Product link for a shared post/reel. Meta sends a CDN URL plus, for reels, the media ID;
 * the shop's own media resolves to its permalink through the Graph API.
 */
async function resolveSharedLink(event: NormalisedEvent): Promise<string | null> {
  for (const att of event.attachments) {
    const fromUrl = att.url ? extractLinkFromMessage(att.url) : undefined;
    if (fromUrl) return fromUrl;
    const mediaId = (att.payload?.reel_video_id ?? att.payload?.ig_post_media_id ?? att.payload?.id) as string | undefined;
    if (mediaId) {
      const permalink = await resolveMediaPermalink(String(mediaId));
      if (permalink) return permalink;
    }
  }
  console.log(`ℹ️ Shared ${event.attachments.map((a) => a.type).join(",") || "item"} could not be resolved to a link (payload keys: ${event.attachments.flatMap((a) => Object.keys(a.payload ?? {})).join(",") || "none"})`);
  return null;
}

async function handleDM(event: NormalisedEvent): Promise<void> {
  const senderId = event.senderId;
  const text = event.text ?? "";
  await upsertLead(PLATFORM, senderId, { entryPoint: entryPointFor(event.kind), lastUserMessageAt: new Date() });

  // 1. An ice-breaker tap that arrived as a message
  const tapPayload = await matchIceBreakerText(text);
  if (tapPayload) {
    await handlePostback({ ...event, kind: "postback", postbackPayload: tapPayload, postbackTitle: text });
    return;
  }

  // 2. DELETE / STOP
  const { isDelete, isStop } = processControlKeywords(text);
  if (isDelete) {
    const reply = await executeDelete(senderId, PLATFORM);
    await sendBotDM(senderId, reply); // not logged: the customer's data was just deleted
    return;
  }
  if (isStop) {
    await replyAndLog(event, await executeStop(senderId, PLATFORM), { context: "stop" });
    return;
  }

  // 3. A phone number anywhere in the message ("Rahul 98765 43210")
  const phone = await capturePhone(PLATFORM, senderId, text);
  if (phone.handled && phone.reply) {
    await replyAndLog(event, phone.reply, { status: "human_needed", context: "lead_capture" });
    return;
  }

  // 4. Product pick: "2", "dusra", "all", "more"
  const selection = parseProductSelection(text);
  if (selection && (event.kind === "dm_text" || event.kind === "dm_quick_reply")) {
    await handleProductSelection(event, selection);
    return;
  }

  // 5. Reply to "May I know your name?" / "no"
  const capture = await handleCaptureStage(PLATFORM, senderId, text);
  if (capture.handled && capture.reply) {
    await replyAndLog(event, capture.reply, { context: "lead_capture" });
    return;
  }

  // 6. Things the bot can't read, and story mentions
  if (event.kind === "dm_attachment") {
    await handleAttachment(event);
    return;
  }
  if (event.kind === "dm_story_mention" && !text) {
    await replyAndLog(event, R.storyMention, { context: "story_mention" });
    return;
  }

  // 7. A reel link (typed or shared) → its products from the database
  const link = event.resolvedLink ?? extractLinkFromMessage(text) ?? null;
  if (event.kind === "dm_share" && !link) {
    await replyAndLog(event, R.shareNotFound, { context: "share" });
    return;
  }
  if (link) {
    await answerForLink(event, link);
    return;
  }

  // 8. A product question about the reel they commented on / asked about before
  const intents = detectAllIntents(text);
  const isProductQuestion = PRODUCT_INTENTS.some((i) => intents.has(i));
  if (isProductQuestion) {
    const context = await getReelContext(senderId);
    if (context?.productIds?.length) {
      await answerFromContext(event, context.productIds, context.reelCode);
      return;
    }
  }

  // 9. Everything else: fixed replies, then Claude for shop questions
  await answerWithAgent(event);
}

async function handleAttachment(event: NormalisedEvent): Promise<void> {
  // Repeated photos/voice notes: someone should look
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data: earlier } = await supabaseAdmin
    .from("conversations")
    .select("id")
    .eq("sender_id", event.senderId)
    .eq("platform", "instagram_dm")
    .eq("context", "attachment")
    .gte("created_at", cutoff)
    .limit(1);
  const repeated = (earlier?.length ?? 0) > 0;
  if (repeated) await setNeedsHuman(event.senderId);
  await replyAndLog(event, R.attachment, { context: "attachment", status: repeated ? "human_needed" : "ai_answered" });
}

async function loadReplyFlags(): Promise<{ showWeight: boolean; showMaking: boolean }> {
  const [showWeight, showMaking] = await Promise.all([
    getConfigBool("reply_show_weight", true),
    getConfigBool("reply_show_making", false),
  ]);
  return { showWeight, showMaking };
}

/** Customer sent a reel link: show its products and remember the reel for follow-ups. */
async function answerForLink(event: NormalisedEvent, link: string): Promise<void> {
  const products = await getProductsForLink(link);
  if (!products.length) {
    await setNeedsHuman(event.senderId);
    await replyAndLog(event, R.productNotFound, { status: "human_needed", postLink: link });
    return;
  }

  const reelCode = extractReelCode(link) ?? "";
  const { showWeight, showMaking } = await loadReplyFlags();
  const reply =
    products.length === 1
      ? `Sat Shri Akal Ji 🙏\n${buildProductDetailReply(products[0], showWeight, showMaking)}`
      : `Sat Shri Akal Ji 🙏 Here are the designs on this reel:\n\n${buildCompactList(products, 1, showWeight, showMaking)}\n\nReply a number for full details.`;

  await setReelContext({ platform: PLATFORM, senderId: event.senderId, reelCode, productIds: products.map((p) => p.id) });
  await recordInterests(event.senderId, reelCode, products, "dm_link");
  if (products.some((p) => productPrice(p) == null)) await setNeedsHuman(event.senderId);
  if (await replyAndLog(event, reply, { postLink: link })) await maybeAskForContact(event.senderId);
}

/** Price/weight/purity question with no link: answer for the reel already in context. */
async function answerFromContext(event: NormalisedEvent, productIds: string[], reelCode: string): Promise<void> {
  const { data: products } = await supabaseAdmin
    .from("products")
    .select("*")
    .in("id", productIds)
    .eq("is_available", true)
    .order("display_order", { ascending: true });

  if (!products?.length) {
    await replyAndLog(event, R.noReelContext);
    return;
  }

  const { showWeight, showMaking } = await loadReplyFlags();
  const reply =
    products.length === 1
      ? `Sat Shri Akal Ji 🙏\n${buildProductDetailReply(products[0], showWeight, showMaking)}`
      : `Sat Shri Akal Ji 🙏\n${buildCompactList(products, 1, showWeight, showMaking)}\n\nReply a number for full details.`;
  await replyAndLog(event, reply, { postLink: reelCode ? `https://www.instagram.com/reel/${reelCode}/` : null });
}

async function answerWithAgent(event: NormalisedEvent): Promise<void> {
  const senderId = event.senderId;
  const redactedText = redactPhone(event.text);
  const history = formatHistoryForClaude(await getConversationHistory(senderId, "instagram_dm", 6));
  const { language, script, locale } = detectLanguage(event.text);

  const { reply, followUp, needsHuman, latencyMs } = await runJewelleryAgent({
    userMessage: redactedText,
    senderName: senderId,
    platform: "instagram_dm",
    messageType: event.kind === "dm_story_reply" ? "story_reply" : "text",
    conversationHistory: history,
    languagePrompt: getLanguagePrompt(language, script),
    locale,
  });

  if (!reply.trim()) return;

  const sent = await sendBotDM(senderId, reply, { disclose: true });
  await saveConversation({
    platform: "instagram_dm",
    sender_id: senderId,
    post_link: null,
    human_message: redactedText || `[${event.kind}]`,
    ai_response: sent.text,
    status: !sent.ok ? "send_failed" : needsHuman ? "human_needed" : "ai_answered",
    latency: latencyMs,
    message_id: sent.messageId,
    context: event.kind === "dm_story_reply" ? "story_reply" : "dm",
  });

  if (!sent.ok) return;
  if (needsHuman) {
    // Escalation: staff take over; the bot stays quiet for this customer for 12 hours
    await pauseBotForSender(senderId, PLATFORM, PAUSE_HOURS);
    return;
  }
  if (followUp) await maybeAskForContact(senderId);
}

async function handleProductSelection(event: NormalisedEvent, selection: ProductSelection): Promise<void> {
  const senderId = event.senderId;
  const context = await getReelContext(senderId);
  if (!context?.productIds?.length) {
    await replyAndLog(event, R.noReelContext);
    return;
  }

  const { data: products } = await supabaseAdmin
    .from("products")
    .select("*")
    .in("id", context.productIds)
    .eq("is_available", true)
    .order("display_order", { ascending: true });

  if (!products?.length) {
    await replyAndLog(event, R.noReelContext);
    return;
  }

  const { showWeight, showMaking } = await loadReplyFlags();
  let reply: string;

  if (selection.type === "all") {
    reply = buildCompactList(products, 1, showWeight, showMaking);
  } else if (selection.type === "more") {
    const page = (context.page ?? 0) + 1;
    const start = page * 3;
    const pageProducts = products.slice(start, start + 3);
    if (!pageProducts.length) {
      reply = "That's all the designs on this reel. Reply 'all' to see them together, or a number for details.";
    } else {
      await setReelContext({ ...context, page });
      reply = buildCompactList(pageProducts, start + 1, showWeight, showMaking);
      if (start + 3 < products.length) reply += "\n\nReply 'more' for more.";
    }
  } else {
    const idx = selection.value;
    if (idx < 0 || idx >= products.length) {
      reply = `Please reply with a number from 1 to ${products.length}, ji.`;
    } else {
      reply = buildProductDetailReply(products[idx], showWeight, showMaking);
      const lead = await getLead(PLATFORM, senderId);
      if (lead && context.reelCode) await markLeadInterestSelected(lead.id, context.reelCode, products[idx].id);
    }
  }

  if (await replyAndLog(event, reply, { postLink: context.reelCode ? `https://www.instagram.com/reel/${context.reelCode}/` : null })) {
    if (selection.type === "number") await maybeAskForContact(senderId);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Ice breakers (deterministic, no Claude)
// ─────────────────────────────────────────────────────────────────────────────

async function handlePostback(event: NormalisedEvent): Promise<void> {
  const payload = event.postbackPayload;
  if (!payload) return;

  if (!(await acquireTapLock(event.senderId, payload))) {
    console.log(`⏭️ Ice breaker ${payload} already answered for this tap`);
    return;
  }

  await upsertLead(PLATFORM, event.senderId, { entryPoint: `ice_breaker:${payload}`, lastUserMessageAt: new Date() });

  let reply: string;
  let status = "ai_answered";
  switch (payload) {
    case "ICE_GOLD_RATE":
      reply = await buildGoldRateReply();
      break;
    case "ICE_REEL_PRICE":
      reply = R.reelPrice;
      break;
    case "ICE_STORE_INFO":
      reply = await buildStoreInfoReply();
      break;
    case "ICE_CALLBACK": {
      // The customer asked for a call: ask again even after an earlier "no"
      const question = await startContactCapture(PLATFORM, event.senderId, { force: true, needsHuman: true });
      reply = question ? `Sure ji 🙏 ${question}` : R.callbackKnown;
      if (!question) await setNeedsHuman(event.senderId);
      status = "human_needed";
      break;
    }
    default:
      reply = R.unknownPostback;
  }

  const sent = await sendBotDM(event.senderId, reply, { disclose: true });
  await saveConversation({
    platform: "instagram_dm",
    sender_id: event.senderId,
    post_link: null,
    human_message: `[Ice breaker: ${event.postbackTitle ?? payload}]`,
    ai_response: sent.text,
    status: sent.ok ? status : "send_failed",
    latency: 0,
    message_id: sent.messageId,
    context: "icebreaker",
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Echoes: notice when staff reply from the Instagram app
// ─────────────────────────────────────────────────────────────────────────────

/** Meta's Page Inbox app: messages it sends were typed by a person in Meta Business Suite. */
const PAGE_INBOX_APP_ID = "263902037430900";

async function handleEcho(event: NormalisedEvent): Promise<void> {
  if (!event.messageId) return;
  if (!(await getConfigBool("pause_on_staff_reply", true))) return;

  // Sent by an app (this bot, or an automation such as an instant reply), not typed by a person
  if (event.echoAppId && event.echoAppId !== PAGE_INBOX_APP_ID) return;

  // The bot records each message ID right after Meta accepts it; the echo can arrive a moment
  // earlier, so give that write time to land before deciding who sent it.
  await sleep(4000);

  const { data: ours, error } = await supabaseAdmin
    .from("outbound_messages")
    .select("message_id")
    .eq("message_id", event.messageId)
    .limit(1);
  if (error) {
    console.error("Echo lookup failed:", error.message);
    return;
  }
  if (ours?.length) return; // sent by the bot or the dashboard

  // Safety net in case Meta's echo ID ever differs from the send response's ID:
  // an echo right after a bot message to this customer is assumed to be that message.
  const recent = new Date(Date.now() - 30_000).toISOString();
  const { data: recentBot } = await supabaseAdmin
    .from("outbound_messages")
    .select("message_id")
    .eq("recipient_id", event.senderId)
    .in("kind", ["bot", "private_reply", "human"])
    .gte("created_at", recent)
    .limit(1);
  if (recentBot?.length) {
    console.log("ℹ️ Echo not matched by ID but follows a bot message — treating as the bot's own");
    return;
  }

  console.log(`👤 Staff replied from the Instagram app — pausing the bot ${PAUSE_HOURS}h for this customer`);
  await pauseBotForSender(event.senderId, PLATFORM, PAUSE_HOURS);
}
