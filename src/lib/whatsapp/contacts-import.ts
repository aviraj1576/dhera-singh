// src/lib/whatsapp/contacts-import.ts
// Pure parsing of contact lists (CSV export from Excel/Google Sheets, or pasted lines) into
// { name, phone_e164 }. No I/O: runs in the browser for the preview and on the server again.
import { normalisePhone, extractPhone } from "@/lib/webhook/text-rules";

export interface ParsedContact {
  name: string | null;
  phone_e164: string;
}

export interface ParseResult {
  contacts: ParsedContact[];
  invalid: { line: number; text: string }[];
  duplicates: number;
}

/** Minimal CSV parser: quoted fields, escaped quotes, CRLF; delimiter auto-detected (, ; or tab). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = [",", ";", "\t"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else field += ch;
      continue;
    }
    if (ch === '"' && field === "") inQuotes = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows.map((r) => r.map((c) => c.trim()));
}

const NAME_HEADERS = /^(name|full ?name|customer ?name|client ?name|contact ?name|first ?name|naam)$/i;
const PHONE_HEADERS = /^(phone|phone ?number|mobile|mobile ?number|mobile ?no\.?|number|whatsapp|whatsapp ?number|contact|contact ?number|cell)$/i;

function cleanName(raw: string): string | null {
  const name = raw.replace(/[^\p{L}\p{M}\s.'-]/gu, " ").replace(/\s+/g, " ").trim();
  return name.length >= 2 ? name.slice(0, 80) : null;
}

/**
 * Contacts from a CSV/pasted list. With a header row, the name and phone columns are found by
 * their titles; without one, each line's phone is found anywhere and the rest is the name
 * ("Rahul Sharma, 98765 43210" or "98765 43210 Rahul").
 */
export function parseContactList(text: string): ParseResult {
  const rows = parseCsv(text);
  const out = new Map<string, ParsedContact>();
  const invalid: { line: number; text: string }[] = [];
  let duplicates = 0;

  let start = 0;
  let nameCol = -1;
  let phoneCol = -1;
  if (rows.length) {
    const header = rows[0];
    nameCol = header.findIndex((h) => NAME_HEADERS.test(h));
    phoneCol = header.findIndex((h) => PHONE_HEADERS.test(h));
    if (phoneCol >= 0) start = 1;
  }

  for (let i = start; i < rows.length; i++) {
    const cells = rows[i];
    let phone: string | null = null;
    let name: string | null = null;

    if (phoneCol >= 0) {
      phone = normalisePhone(cells[phoneCol] ?? "");
      name = nameCol >= 0 ? cleanName(cells[nameCol] ?? "") : null;
    } else {
      const joined = cells.join(" ");
      const found = extractPhone(joined);
      if (found) {
        phone = found.e164;
        name = cleanName(joined.replace(found.raw, " "));
      }
    }

    if (!phone) {
      invalid.push({ line: i + 1, text: cells.join(", ").slice(0, 80) });
      continue;
    }
    const existing = out.get(phone);
    if (existing) {
      duplicates++;
      if (!existing.name && name) existing.name = name;
      continue;
    }
    out.set(phone, { name, phone_e164: phone });
  }

  return { contacts: [...out.values()], invalid, duplicates };
}

/** Tag text → normalised tags: "Diwali 2026, VIP" → ["diwali-2026", "vip"]. */
export function parseTags(input: string): string[] {
  return [...new Set(
    input
      .split(/[,;\n]/)
      .map((t) => t.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40))
      .filter(Boolean)
  )].slice(0, 20);
}
