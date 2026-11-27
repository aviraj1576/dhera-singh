// Unit tests for the bot's text rules. Run: npm test (Node 22.6+ strips the TypeScript types).
import assert from "node:assert/strict";
import {
  shouldReplyToComment, shouldSkipComment, extractReelCode, parseProductSelection,
  processControlKeywords, extractPhone, redactPhone, extractName, isRefusal,
} from "../src/lib/webhook/text-rules.ts";

let n = 0;
const t = (name: string, fn: () => void) => { fn(); n++; };

t("real comments that were skipped in production now pass intent mode", () => {
  for (const c of ["Pp", "PP", "pp", "Price", "Price please", "Weight", "Weight plz", "Details please 🙏", "Weight and price ??", "Is this available", "P", "Rate?", "Kitna gram hai", "DM", "₹?"]) {
    assert.equal(shouldReplyToComment(c, "intent"), true, c);
    assert.equal(shouldSkipComment(c), false, c);
  }
});
t("non-questions are skipped in intent mode", () => {
  for (const c of ["nice", "Beautiful 😍", "Wow", "@friend", "@a @b", "😍😍", "Gorgeous design"]) assert.equal(shouldReplyToComment(c, "intent"), false, c);
  for (const c of ["😍😍", "@a @b", "!!!"]) assert.equal(shouldSkipComment(c), true, c);
  assert.equal(shouldReplyToComment("nice", "all"), true);
  assert.equal(shouldReplyToComment("@friend", "all"), false);
});
t("reel codes from /p/ and /reel/ are the same", () => {
  assert.equal(extractReelCode("https://www.instagram.com/p/DadBfzQpiMc/"), "DadBfzQpiMc");
  assert.equal(extractReelCode("https://www.instagram.com/reel/DadBfzQpiMc/?igsh=abc"), "DadBfzQpiMc");
  assert.equal(extractReelCode("https://instagram.com/reels/Dc-x_9/"), "Dc-x_9");
  assert.equal(extractReelCode("https://developers.facebook.com/apps/1/dashboard/"), null);
});
t("product selection only when the whole message is a pick", () => {
  assert.deepEqual(parseProductSelection("2"), { type: "number", value: 1 });
  assert.deepEqual(parseProductSelection("#3"), { type: "number", value: 2 });
  assert.deepEqual(parseProductSelection("2nd"), { type: "number", value: 1 });
  assert.deepEqual(parseProductSelection("No 2"), { type: "number", value: 1 });
  assert.deepEqual(parseProductSelection("Dusra"), { type: "number", value: 1 });
  assert.deepEqual(parseProductSelection("second one"), { type: "number", value: 1 });
  assert.deepEqual(parseProductSelection("All"), { type: "all" });
  assert.deepEqual(parseProductSelection("more"), { type: "more" });
  for (const m of ["Rahul 98765 43210", "9876543210", "22k", "price of 2 grams", "is the first one gold?", "0", "first time buying", "hi"]) assert.equal(parseProductSelection(m), null, m);
});
t("DELETE/STOP only as whole message", () => {
  assert.deepEqual(processControlKeywords("DELETE"), { isDelete: true, isStop: false });
  assert.deepEqual(processControlKeywords("delete my data."), { isDelete: true, isStop: false });
  assert.deepEqual(processControlKeywords("Stop"), { isDelete: false, isStop: true });
  assert.deepEqual(processControlKeywords("ਮੇਰਾ ਡੇਟਾ ਹਟਾਓ"), { isDelete: true, isStop: false });
  for (const m of ["I deleted the reel link", "is there a bus stop near the shop", "can you remove the stones", "non stop"]) assert.deepEqual(processControlKeywords(m), { isDelete: false, isStop: false }, m);
});
t("phone numbers", () => {
  assert.deepEqual(extractPhone("Rahul 98765 43210"), { e164: "+919876543210", raw: "98765 43210" });
  assert.equal(extractPhone("+91 98765-43210")?.e164, "+919876543210");
  assert.equal(extractPhone("09876543210")?.e164, "+919876543210");
  assert.equal(extractPhone("919876543210")?.e164, "+919876543210");
  assert.equal(extractPhone("+44 7700 900123")?.e164, "+447700900123");
  for (const m of ["22k 10 gram", "price 245325", "1234567890", "LBRL/413", "1234567890123456"]) assert.equal(extractPhone(m), null, m);
  assert.equal(redactPhone("Rahul 98765 43210 call me"), "Rahul [phone shared] call me");
  assert.equal(redactPhone("price 245325"), "price 245325");
});
t("names", () => {
  assert.equal(extractName("Rahul 98765 43210"), "Rahul");
  assert.equal(extractName("Rahul Sharma"), "Rahul Sharma");
  assert.equal(extractName("my name is Simran"), "Simran");
  assert.equal(extractName("Mera naam Gurpreet hai"), "Gurpreet");
  assert.equal(extractName("ਮੇਰਾ ਨਾਮ ਹਰਪ੍ਰੀਤ ਹੈ"), "ਹਰਪ੍ਰੀਤ");
  assert.equal(extractName("राहुल"), "राहुल");
  for (const m of ["hi", "ok", "price?", "what is the weight", "98765 43210", "Yes", "22k"]) assert.equal(extractName(m), null, m);
});
t("refusals are whole-message", () => {
  for (const m of ["No", "nahi", "Later", "no thanks", "ਨਹੀਂ"]) assert.equal(isRefusal(m), true, m);
  for (const m of ["now", "I know", "not sure about the design", "nose ring price"]) assert.equal(isRefusal(m), false, m);
});
console.log(`all ${n} groups passed`);
