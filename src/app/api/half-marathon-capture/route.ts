import type { captureObserver } from '../../../../tools/data-reliability/receiptObserver'
import { permitsServices, serviceDenied } from "@/lib/deployment.server";
import { handleCaptureRequest } from '../../../../tools/race-validation/capture-service'
import { handlePredictionValidation } from '../../../../tools/race-validation/prediction-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
// Both collectors share this route. Each has bounded retries; Hobby Fluid Compute permits up to 300 seconds.
export const maxDuration = 300

export async function GET(request: Request) {
  if (!permitsServices()) return serviceDenied();
  const mode = new URL(request.url).searchParams.get('mode')
  if (mode?.startsWith('validation-')) return handlePredictionValidation(request, { env: process.env })
  // Existing checkpoint capture and preflight keep their own protocol, gating and responses.
  const observation: { active: ReturnType<typeof captureObserver> } = { active: null }
  try {
    const legacy = await handleCaptureRequest(request, { env: process.env }, observation)
    if (mode || process.env.PREDICTION_VALIDATION_ENABLED !== 'true') {
      observation.active?.end(legacy.status, { status: 'off' })
      return legacy
    }
    const validation = await handlePredictionValidation(request, { env: process.env })
    const body = { checkpoint: await legacy.json(), validation: await validation.json() }
    const response = Response.json(body, {
      status: !legacy.ok ? legacy.status : validation.ok ? legacy.status : validation.status, headers: { 'Cache-Control': 'no-store' },
    })
    observation.active?.end(response.status, body.validation)
    return response
  } catch (error) {
    observation.active?.interrupt()
    throw error
  }
}
