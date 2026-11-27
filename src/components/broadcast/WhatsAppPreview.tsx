"use client";
// A phone-style preview of a WhatsApp template message: header, body with *bold* / _italic_ /
// ~strike~ formatting, footer and buttons, with variables filled in.
import { Reply, ExternalLink, Phone, List, ImageIcon } from "lucide-react";
import type { ReactNode } from "react";

export interface PreviewButton {
  type: string; // QUICK_REPLY | URL | PHONE_NUMBER
  text: string;
}

interface Props {
  headerFormat: string; // NONE | TEXT | IMAGE
  headerText?: string;
  headerImageUrl?: string | null;
  body: string;
  footer?: string;
  buttons: PreviewButton[];
  values: Record<string, string>;
  businessName?: string;
}

const PARAM = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/** Variables become their value (gold) or stay visible as {{name}} when empty. */
function withParams(text: string, values: Record<string, string>, keyBase: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const m of text.matchAll(PARAM)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const v = values[m[1]];
    out.push(
      <span key={`${keyBase}-p${i++}`} className={v ? "bg-[#FDF6E3] text-[#8A6A1F] rounded px-0.5" : "bg-amber-100 text-amber-800 rounded px-0.5"}>
        {v || `{{${m[1]}}}`}
      </span>
    );
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** WhatsApp formatting: *bold*, _italic_, ~strikethrough~ (single line spans). */
function formatLine(line: string, values: Record<string, string>, key: string): ReactNode[] {
  const parts = line.split(/(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~)/g);
  return parts.map((part, idx) => {
    const k = `${key}-${idx}`;
    if (/^\*[^*]+\*$/.test(part)) return <strong key={k}>{withParams(part.slice(1, -1), values, k)}</strong>;
    if (/^_[^_]+_$/.test(part)) return <em key={k}>{withParams(part.slice(1, -1), values, k)}</em>;
    if (/^~[^~]+~$/.test(part)) return <s key={k}>{withParams(part.slice(1, -1), values, k)}</s>;
    return <span key={k}>{withParams(part, values, k)}</span>;
  });
}

const BUTTON_ICON: Record<string, ReactNode> = {
  QUICK_REPLY: <Reply size={14} />,
  URL: <ExternalLink size={14} />,
  PHONE_NUMBER: <Phone size={14} />,
};

export default function WhatsAppPreview({ headerFormat, headerText, headerImageUrl, body, footer, buttons, values, businessName = "Dhera Singh Jewellers" }: Props) {
  // WhatsApp shows at most 3 buttons; with more, the third becomes "See all options"
  const shown = buttons.length > 3 ? buttons.slice(0, 2) : buttons;

  return (
    <div className="rounded-[2rem] border-[6px] border-[#1F1F1F] bg-[#1F1F1F] shadow-[0_20px_60px_rgba(0,0,0,0.15)] overflow-hidden max-w-[340px] mx-auto">
      <div className="bg-[#075E54] text-white px-4 py-3 flex items-center gap-3">
        <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center text-xs font-bold">DS</div>
        <div className="leading-tight">
          <div className="text-sm font-semibold">{businessName}</div>
          <div className="text-[10px] opacity-80">Business account</div>
        </div>
      </div>

      <div className="bg-[#EFEAE2] px-3 py-5 min-h-[360px]">
        <div className="max-w-[92%]">
          <div className="bg-white rounded-lg rounded-tl-none shadow-sm overflow-hidden">
            {headerFormat === "IMAGE" &&
              (headerImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img src={headerImageUrl} alt="Header" className="w-full aspect-[1.91/1] object-cover" />
              ) : (
                <div className="w-full aspect-[1.91/1] bg-[#DCE3E8] flex flex-col items-center justify-center text-[#7A8A94] text-xs gap-1">
                  <ImageIcon size={22} /> Image
                </div>
              ))}
            <div className="px-2.5 pt-2 pb-1.5 text-[13.5px] leading-[1.35] text-[#111B21]">
              {headerFormat === "TEXT" && headerText?.trim() && (
                <div className="font-bold mb-1">{withParams(headerText, values, "h")}</div>
              )}
              <div className="whitespace-pre-wrap break-words">
                {(body || "Your message…").split("\n").map((line, i) => (
                  <div key={i}>{line ? formatLine(line, values, `b${i}`) : " "}</div>
                ))}
              </div>
              {footer?.trim() && <div className="text-[11.5px] text-[#667781] mt-1.5">{footer}</div>}
              <div className="text-right text-[10px] text-[#667781] mt-0.5">11:24</div>
            </div>
          </div>

          {buttons.length > 0 && (
            <div className="mt-1 flex flex-col gap-1">
              {shown.map((b, i) => (
                <div key={i} className="bg-white rounded-lg shadow-sm py-2 text-center text-[13px] text-[#027EB5] font-medium flex items-center justify-center gap-1.5">
                  {BUTTON_ICON[b.type] ?? null}
                  {b.text || "Button"}
                </div>
              ))}
              {buttons.length > 3 && (
                <div className="bg-white rounded-lg shadow-sm py-2 text-center text-[13px] text-[#027EB5] font-medium flex items-center justify-center gap-1.5">
                  <List size={14} /> See all options
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
