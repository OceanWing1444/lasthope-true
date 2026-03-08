import { config } from '../config.js'

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function parseNumeric(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function parseInteger(value) {
  const parsed = Number.parseInt(String(value), 10)
  return Number.isFinite(parsed) ? parsed : null
}

function extractJsonText(text) {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i)
  if (fenced?.[1]) {
    return fenced[1].trim()
  }

  const genericFence = text.match(/```\s*([\s\S]*?)```/)
  if (genericFence?.[1]) {
    return genericFence[1].trim()
  }

  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    return text.slice(start, end + 1).trim()
  }

  return text.trim()
}

function normalizeGeminiResponse(parsed) {
  const severityRaw =
    parseNumeric(parsed.severity_1_to_10) ??
    parseNumeric(parsed.severity) ??
    parseNumeric(parsed.severityScore)

  const radiusRaw =
    parseNumeric(parsed.impact_radius_km) ??
    parseNumeric(parsed.radius_km) ??
    parseNumeric(parsed.radiusKm)

  if (severityRaw === null || radiusRaw === null) {
    return null
  }

  const confidenceRaw =
    parseNumeric(parsed.confidence_0_to_1) ??
    parseNumeric(parsed.confidence) ??
    0.5

  const estimatedPeopleRaw =
    parseInteger(parsed.estimated_people_in_radius) ??
    parseInteger(parsed.estimatedAffectedPeople) ??
    parseInteger(parsed.estimated_people)

  const recommendedPerPersonRaw =
    parseInteger(parsed.recommended_payout_per_person_minor) ??
    parseInteger(parsed.payout_per_person_minor) ??
    parseInteger(parsed.recommendedPerPersonMinor)

  const disasterType = String(
    parsed.disaster_type || parsed.disasterType || 'unknown'
  )
    .trim()
    .slice(0, 80)

  const reason = String(parsed.reason || parsed.rationale || '')
    .trim()
    .slice(0, 260)

  const estimatedPeople = clamp(estimatedPeopleRaw ?? 1, 1, 100000)

  // If Gemini omits payout recommendation, use a bounded heuristic fallback.
  const fallbackPerPerson = Math.round(
    clamp(severityRaw, 1, 10) * 120 + clamp(radiusRaw, 0.5, 200) * 8
  )

  const recommendedPerPersonMinor = clamp(
    recommendedPerPersonRaw ?? fallbackPerPerson,
    100,
    500000
  )

  const recommendedTotalMinor = clamp(
    recommendedPerPersonMinor * estimatedPeople,
    100,
    500000000
  )

  return {
    provider: 'gemini',
    severity: Number(clamp(severityRaw, 1, 10).toFixed(1)),
    radiusKm: Number(clamp(radiusRaw, 0.5, 500).toFixed(1)),
    confidence: Number(clamp(confidenceRaw, 0, 1).toFixed(2)),
    disasterType,
    reason,
    estimatedPeople,
    recommendedPayoutPerPersonMinor: Number(recommendedPerPersonMinor),
    recommendedTotalPayoutMinor: Number(recommendedTotalMinor)
  }
}

export async function inferDisasterSignals({
  title,
  description,
  city,
  latitude,
  longitude
}) {
  if (!config.gemini.apiKey) {
    return null
  }

  const endpoint =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=AIzaSyCtLjZnhrbPt1i24uMFWa-6o5E8csTOuZ0"

  const prompt = [
    'You are a disaster severity analyst for emergency payouts.',
    'Based on the incident data, estimate severity, likely impact radius, and fair payout recommendation.',
    'Return ONLY JSON with this exact schema:',
    '{"severity_1_to_10":number,"impact_radius_km":number,"disaster_type":string,"confidence_0_to_1":number,"estimated_people_in_radius":integer,"recommended_payout_per_person_minor":integer,"reason":string}',
    'Rules:',
    '- severity_1_to_10 must be between 1 and 10',
    '- impact_radius_km must be a positive number',
    '- confidence_0_to_1 between 0 and 1',
    '- estimated_people_in_radius must be >= 1',
    '- recommended_payout_per_person_minor should reflect urgency and severity',
    '- reason max 200 chars',
    '',
    `title: ${title}`,
    `description: ${description}`,
    `city: ${city}`,
    `latitude: ${latitude}`,
    `longitude: ${longitude}`
  ].join('\n')

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 12000)

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`Gemini API error ${response.status}: ${errorText}`)
    }

    const payload = await response.json()
    const text = (payload.candidates || [])
      .flatMap((candidate) => candidate.content?.parts || [])
      .map((part) => part.text || '')
      .join('\n')
      .trim()

    if (!text) {
      throw new Error('Gemini response had no text content')
    }

    const parsed = JSON.parse(extractJsonText(text))
    return normalizeGeminiResponse(parsed)
  } catch (error) {
    console.warn('[gemini] failed to infer disaster signals:', error.message)
    return null
  } finally {
    clearTimeout(timeoutId)
  }
}
