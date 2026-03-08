function toRadians(value) {
  return (value * Math.PI) / 180
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const earthRadiusKm = 6371
  const dLat = toRadians(lat2 - lat1)
  const dLon = toRadians(lon2 - lon1)

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return earthRadiusKm * c
}

const KEYWORD_RULES = [
  { pattern: /flood|storm|cyclone|hurricane/i, weight: 20 },
  { pattern: /fire|wildfire|burning|smoke/i, weight: 20 },
  { pattern: /gun|shooting|attack|explosion|riot/i, weight: 30 },
  { pattern: /injury|bleeding|hospital|urgent/i, weight: 15 },
  { pattern: /earthquake|landslide|collapse/i, weight: 20 }
]

function labelFromScore(score) {
  if (score >= 75) {
    return 'critical'
  }
  if (score >= 55) {
    return 'high'
  }
  if (score >= 30) {
    return 'medium'
  }
  return 'low'
}

function scoreFromAiAssessment(aiAssessment) {
  if (!aiAssessment) {
    return null
  }

  const severityComponent = aiAssessment.severity * 8
  const radiusComponent = clamp(aiAssessment.radiusKm, 0, 100) / 2
  const confidenceWeight = 0.65 + clamp(aiAssessment.confidence, 0, 1) * 0.35

  return clamp(
    Math.round((severityComponent + radiusComponent) * confidenceWeight),
    0,
    100
  )
}

function recommendedPayoutPerPersonFallback(score, radiusKm) {
  const base = Math.round(score * 20)
  const radiusAdjustment = Math.round(clamp(radiusKm || 5, 1, 100) * 6)
  return clamp(base + radiusAdjustment, 200, 500000)
}

export function analyzeIncident({
  description,
  latitude,
  longitude,
  dangerZones,
  aiAssessment
}) {
  let keywordScore = 0
  for (const rule of KEYWORD_RULES) {
    if (rule.pattern.test(description)) {
      keywordScore += rule.weight
    }
  }

  let zoneScore = 0
  const matchedZones = []

  for (const zone of dangerZones) {
    const distance = haversineKm(
      latitude,
      longitude,
      zone.latitude,
      zone.longitude
    )

    const influenceRadius = zone.radius_km * 1.5
    if (distance <= influenceRadius) {
      const proximityFactor = Math.max(0, 1 - distance / influenceRadius)
      const scoreContribution = zone.severity * proximityFactor * 8
      zoneScore = Math.max(zoneScore, scoreContribution)

      matchedZones.push({
        id: zone.id,
        name: zone.name,
        distanceKm: Number(distance.toFixed(2)),
        severity: zone.severity
      })
    }
  }

  const heuristicScore = Math.min(100, Math.round(keywordScore + zoneScore))
  const aiScore = scoreFromAiAssessment(aiAssessment)
  const rawScore =
    aiScore === null
      ? heuristicScore
      : Math.round(heuristicScore * 0.55 + aiScore * 0.45)

  const riskLabel = labelFromScore(rawScore)

  const shouldAutoPayout = riskLabel === 'high' || riskLabel === 'critical'

  const aiAvailable = Boolean(aiAssessment)
  const estimatedPeople = aiAvailable ? aiAssessment.estimatedPeople : 1
  const recommendedPayoutPerPersonMinor = aiAvailable
    ? aiAssessment.recommendedPayoutPerPersonMinor
    : recommendedPayoutPerPersonFallback(rawScore, 5)
  const recommendedTotalPayoutMinor = aiAvailable
    ? aiAssessment.recommendedTotalPayoutMinor
    : recommendedPayoutPerPersonMinor

  const summaryParts = [
    `Risk score: ${rawScore}/100 (${riskLabel.toUpperCase()}).`,
    `Heuristic score: ${heuristicScore}/100.${
      aiScore === null ? '' : ` Gemini score: ${aiScore}/100.`
    }`,
    aiAvailable
      ? `Gemini detected ${aiAssessment.disasterType} with severity ${aiAssessment.severity}/10 and radius ${aiAssessment.radiusKm}km (confidence ${aiAssessment.confidence}).`
      : 'Gemini AI data not available, using heuristic-only scoring.',
    `Suggested payout per person: ${recommendedPayoutPerPersonMinor} minor units for approx ${estimatedPeople} people (total ${recommendedTotalPayoutMinor}).`,
    matchedZones.length
      ? `Matched zones: ${matchedZones
          .map((zone) => `${zone.name} (${zone.distanceKm}km)`)
          .join(', ')}.`
      : 'No configured danger zone was close to this location.',
    shouldAutoPayout
      ? 'This report is eligible for emergency payout review.'
      : 'This report is logged for monitoring and manual review.'
  ]

  return {
    score: rawScore,
    label: riskLabel,
    matchedZones,
    shouldAutoPayout,
    summary: summaryParts.join(' '),
    heuristicScore,
    aiScore,
    ai: aiAvailable
      ? {
          available: true,
          provider: aiAssessment.provider,
          severity: aiAssessment.severity,
          radiusKm: aiAssessment.radiusKm,
          disasterType: aiAssessment.disasterType,
          confidence: aiAssessment.confidence,
          reason: aiAssessment.reason,
          estimatedPeople: aiAssessment.estimatedPeople,
          recommendedPayoutPerPersonMinor:
            aiAssessment.recommendedPayoutPerPersonMinor,
          recommendedTotalPayoutMinor: aiAssessment.recommendedTotalPayoutMinor
        }
      : {
          available: false
        },
    estimatedPeople,
    recommendedPayoutPerPersonMinor,
    recommendedTotalPayoutMinor
  }
}
