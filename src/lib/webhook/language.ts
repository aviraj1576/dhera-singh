// src/lib/webhook/language.ts

/**
 * Detect language and script from text
 * Returns: { language, script, locale }
 */
export function detectLanguage(text: string): {
  language: "punjabi" | "hindi" | "english" | "mixed";
  script: "gurmukhi" | "devanagari" | "roman" | "mixed";
  locale: string;
} {
  if (!text?.trim()) {
    return { language: "english", script: "roman", locale: "en" };
  }

  const hasGurmukhi = /[\u0A00-\u0A7F]/.test(text);
  const hasDevanagari = /[\u0900-\u097F]/.test(text);
  const hasLatin = /[a-zA-Z]/.test(text);
  const hasDigits = /[\u0660-\u0669\u0966-\u096F\u0A66-\u0A6F]/.test(text);

  // Punjabi keywords (Roman and Gurmukhi)
  const punjabiWords = [
    "sat sri akal", "waheguru", "ji", "hanji", "hnji", "shukriya",
    "mera", "naam", "hai", "ki", "kitna", "price", "rate", "wajan",
    "vajan", "purity", "karat", "sona", "chandi", "necklace", "earrings",
    "set", "bridal", "polki", "diamond", "stone", "making",
    "ਕੀ", "ਕਿੰਨਾ", "ਵਜਨ", "ਸੋਨਾ", "ਚਾਂਦੀ", "ਨੈਕਲੇਸ", "ਇਅਰਰਿੰਗਸ",
    "ਸੈੱਟ", "ਬ੍ਰਾਈਡਲ", "ਪੌਲਕੀ", "ਡਾਇਮੰਡ", "ਸਟੋਨ", "ਮੇਕਿੰਗ",
    "ਮੇਰਾ", "ਨਾਮ", "ਜੀ", "ਹਾਂਜੀ", "ਸਤ", "ਸ੍ਰੀ", "ਅਕਾਲ"
  ];

  // Hindi keywords (Roman and Devanagari)
  const hindiWords = [
    "namaste", "dhanyawad", "shukriya", "mera", "naam", "hai", "kya",
    "kitna", "price", "rate", "wajan", "vajan", "purity", "karat",
    "sona", "chandi", "necklace", "earrings", "set", "bridal",
    "polki", "diamond", "stone", "making",
    "क्या", "कितना", "वजन", "सोना", "चांदी", "नेकलेस", "इयररिंग्स",
    "सेट", "ब्राइडल", "पोल्की", "डायमंड", "स्टोन", "मेकिंग",
    "मेरा", "नाम", "है", "धन्यवाद", "नमस्ते"
  ];

  const lower = text.toLowerCase();
  let punjabiScore = 0;
  let hindiScore = 0;

  for (const w of punjabiWords) if (lower.includes(w)) punjabiScore++;
  for (const w of hindiWords) if (lower.includes(w)) hindiScore++;

  let language: "punjabi" | "hindi" | "english" | "mixed" = "english";
  if (punjabiScore > hindiScore && punjabiScore > 0) language = "punjabi";
  else if (hindiScore > punjabiScore && hindiScore > 0) language = "hindi";
  else if (punjabiScore > 0 && hindiScore > 0) language = "mixed";

  let script: "gurmukhi" | "devanagari" | "roman" | "mixed" = "roman";
  if (hasGurmukhi && hasDevanagari) script = "mixed";
  else if (hasGurmukhi) script = "gurmukhi";
  else if (hasDevanagari) script = "devanagari";

  // Locale for Meta API
  let locale = "en";
  if (language === "punjabi") locale = script === "gurmukhi" ? "pa_IN" : "pa_Latn";
  else if (language === "hindi") locale = script === "devanagari" ? "hi_IN" : "hi_Latn";

  return { language, script, locale };
}

/**
 * One instruction line for the Claude prompt: mirror the customer's language and script.
 * Script is detected reliably from the characters; for Roman letters the model judges whether
 * it is English, Punjabi or Hindi from the words themselves.
 */
export function getLanguagePrompt(_language: string, script: string): string {
  if (script === "gurmukhi") return "The customer wrote in Punjabi using Gurmukhi script: reply in Punjabi in Gurmukhi script.";
  if (script === "devanagari") return "The customer wrote in Hindi using Devanagari script: reply in Hindi in Devanagari script.";
  if (script === "mixed") return "The customer mixed scripts: reply in the script they used most.";
  return "The customer wrote in Roman letters: reply in the same language they used (English, or Punjabi/Hindi written in Roman letters), also in Roman letters.";
}
