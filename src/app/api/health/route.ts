// src/app/api/health/route.ts
import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth";
import { checkTokenHealth } from "@/lib/webhook/graph-client";

/**
 * Staff-only health check. Returns booleans/status words only, never values.
 * Also refreshes admin_config.token_status (valid on success; invalid is set by the Graph client on error 190).
 */
export async function GET(request: NextRequest) {
  const authResult = await requireStaff(request, ["admin", "agent"]);
  if (authResult instanceof NextResponse) return authResult;

  let tokenStatus: "valid" | "invalid" | "error" = "error";
  try {
    const { valid, error } = await checkTokenHealth();
    tokenStatus = valid ? "valid" : error?.code === 190 ? "invalid" : "error";
  } catch {
    tokenStatus = "error";
  }

  return NextResponse.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    services: {
      database: "connected",
      meta_token: tokenStatus,
      anthropic: process.env.ANTHROPIC_API_KEY ? "configured" : "missing",
    },
  });
}
