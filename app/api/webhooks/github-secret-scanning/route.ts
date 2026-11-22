import { getSecretScanningDeps, handleSecretScanning } from "@/lib/http/handlers/secretScanning";

export const dynamic = "force-dynamic";

// GitHub's secret scanning partner programme posts here. Only POST is answered; the handler verifies the signature first.
export function POST(request: Request): Promise<Response> {
  return handleSecretScanning(request, getSecretScanningDeps());
}
