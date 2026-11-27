// Unit tests for WhatsApp template rules and contact-list parsing. Run: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractParams, slugifyTemplateName, validateTemplateDraft, buildCreatePayload, buildSendComponents,
  templateShape, checkMapping, resolveParam, orderButtons, type TemplateDraft,
} from "../src/lib/whatsapp/templates.ts";
import { parseCsv, parseContactList, parseTags } from "../src/lib/whatsapp/contacts-import.ts";

const draft = (over: Partial<TemplateDraft> = {}): TemplateDraft => ({
  name: "new_collection",
  language: "en",
  category: "MARKETING",
  header: { format: "NONE" },
  body: "Sat Shri Akal {{customer_name}} ji, our new collection is here.",
  footer: "Reply STOP to stop offers",
  buttons: [{ type: "QUICK_REPLY", text: "Stop promotions" }],
  examples: { customer_name: "Rahul" },
  ...over,
});

test("params and names", () => {
  assert.deepEqual(extractParams("Hi {{customer_name}}, {{offer}} till {{ last_date }} {{offer}}"), ["customer_name", "offer", "last_date"]);
  assert.equal(slugifyTemplateName("Diwali Offer 2026!"), "diwali_offer_2026");
  assert.equal(slugifyTemplateName("  Naya   collection — Patiala "), "naya_collection_patiala");
});

test("valid draft passes and builds Meta's named-parameter payload", () => {
  assert.deepEqual(validateTemplateDraft(draft()), { ok: true });
  const p = buildCreatePayload(draft({ header: { format: "IMAGE", handle: "4::abc" } })) as { parameter_format: string; components: { type: string; example?: unknown; format?: string }[] };
  assert.equal(p.parameter_format, "named");
  assert.deepEqual(p.components.map((c) => c.type), ["HEADER", "BODY", "FOOTER", "BUTTONS"]);
  assert.deepEqual(p.components[0], { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::abc"] } });
  assert.deepEqual(p.components[1].example, { body_text_named_params: [{ param_name: "customer_name", example: "Rahul" }] });
});

test("drafts Meta would reject are caught first", () => {
  const bad = (over: Partial<TemplateDraft>) => validateTemplateDraft(draft(over)).ok;
  assert.equal(bad({ name: "Bad Name" }), false);
  assert.equal(bad({ body: "{{customer_name}} our new collection is here" }), false, "starts with a variable");
  assert.equal(bad({ body: "Our new collection is here {{customer_name}}." }), false, "ends with a variable");
  assert.equal(bad({ body: "Hi {{a}} {{b}} there" , examples: { a: "x", b: "y" } }), false, "adjacent variables");
  assert.equal(bad({ examples: {} }), false, "missing example");
  assert.equal(bad({ footer: "Hi {{customer_name}}" }), false, "variable in footer");
  assert.equal(bad({ header: { format: "IMAGE", handle: "" } }), false, "image header without sample");
  assert.equal(bad({ buttons: [{ type: "URL", text: "Shop", url: "example.com" }] }), false, "url without https");
  assert.equal(bad({ buttons: [{ type: "PHONE_NUMBER", text: "Call", phone_number: "98762" }] }), false, "short phone");
  assert.equal(bad({ buttons: Array.from({ length: 11 }, (_, i) => ({ type: "QUICK_REPLY" as const, text: `Option ${i}` })) }), false, "11 buttons");
  assert.equal(bad({ buttons: [{ type: "QUICK_REPLY", text: "Yes" }, { type: "QUICK_REPLY", text: "yes" }] }), false, "duplicate labels");
});

test("quick replies are grouped before other buttons", () => {
  const ordered = orderButtons([
    { type: "URL", text: "Website", url: "https://x.in" },
    { type: "QUICK_REPLY", text: "Prices" },
    { type: "PHONE_NUMBER", text: "Call", phone_number: "+919876297973" },
    { type: "QUICK_REPLY", text: "Stop promotions" },
  ]);
  assert.deepEqual(ordered.map((b) => b.type), ["QUICK_REPLY", "QUICK_REPLY", "URL", "PHONE_NUMBER"]);
});

test("send components: named params personalised per contact, image header, fallback", () => {
  const t = {
    parameter_format: "NAMED",
    components: [
      { type: "HEADER", format: "IMAGE" },
      { type: "BODY", text: "Hello {{customer_name}} ji, enjoy {{offer}} this week." },
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Stop promotions" }] },
    ],
  };
  const mapping = { customer_name: { source: "contact_first_name" as const, fallback: "ji" }, offer: { source: "static" as const, value: "20% off\nmaking" } };
  assert.equal(checkMapping(templateShape(t), mapping, null), "Upload the image to send in the header.");
  assert.equal(checkMapping(templateShape(t), mapping, "media123"), null);

  assert.deepEqual(buildSendComponents(t, mapping, "Rahul Sharma", "media123"), [
    { type: "header", parameters: [{ type: "image", image: { id: "media123" } }] },
    { type: "body", parameters: [
      { type: "text", parameter_name: "customer_name", text: "Rahul" },
      { type: "text", parameter_name: "offer", text: "20% off making" },
    ] },
  ]);
  assert.equal(resolveParam(mapping.customer_name, null), "ji");
  assert.equal(resolveParam(mapping.customer_name, "  "), "ji");
});

test("positional templates (made in WhatsApp Manager) send params in order", () => {
  const t = { components: [{ type: "BODY", text: "Hi {{1}}, your order {{2}} is ready." }, { type: "BUTTONS", buttons: [{ type: "URL", text: "Track", url: "https://x.in/o/{{1}}" }] }] };
  const shape = templateShape(t);
  assert.equal(shape.named, false);
  assert.deepEqual(shape.dynamicUrlButtons, [{ index: 0, text: "Track", param: "1" }]);
  const comps = buildSendComponents(t, { "1": { source: "contact_name", fallback: "ji" }, "2": { source: "static", value: "DSJ-1" }, button_0: { source: "static", value: "DSJ 1" } }, "Simran", null);
  assert.deepEqual(comps, [
    { type: "body", parameters: [{ type: "text", text: "Simran" }, { type: "text", text: "DSJ-1" }] },
    { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "DSJ%201" }] },
  ]);
});

test("CSV parsing: quotes, delimiters, BOM", () => {
  assert.deepEqual(parseCsv('﻿name,phone\n"Sharma, Rahul",98765 43210\r\nSimran,"+91 99887 76655"\n'), [
    ["name", "phone"], ["Sharma, Rahul", "98765 43210"], ["Simran", "+91 99887 76655"],
  ]);
  assert.deepEqual(parseCsv("Naam;Mobile\nGurpreet;9876543210"), [["Naam", "Mobile"], ["Gurpreet", "9876543210"]]);
});

test("contact lists with and without a header row", () => {
  const withHeader = parseContactList("Customer Name,Mobile No.,City\nRahul Sharma,98765 43210,Patiala\nSimran,09988776655,Nabha\nBad Row,12345,X\nRahul again,+91 98765-43210,Patiala");
  assert.deepEqual(withHeader.contacts, [
    { name: "Rahul Sharma", phone_e164: "+919876543210" },
    { name: "Simran", phone_e164: "+919988776655" },
  ]);
  assert.equal(withHeader.invalid.length, 1);
  assert.equal(withHeader.duplicates, 1);

  const pasted = parseContactList("Rahul Sharma 98765 43210\n9988776655 Simran Kaur\n+44 7700 900123\nhello");
  assert.deepEqual(pasted.contacts, [
    { name: "Rahul Sharma", phone_e164: "+919876543210" },
    { name: "Simran Kaur", phone_e164: "+919988776655" },
    { name: null, phone_e164: "+447700900123" },
  ]);
  assert.equal(pasted.invalid.length, 1);
});

test("tags", () => {
  assert.deepEqual(parseTags("Diwali 2026, VIP, vip ,, Bridal-Leads"), ["diwali-2026", "vip", "bridal-leads"]);
});
