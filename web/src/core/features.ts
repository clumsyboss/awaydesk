export const FEATURES = [
  "reachBanner",
  "needsYouBadge",
  "securityVerdict",
  "shareNotes",
  "statusCause",
] as const

export type Feature = (typeof FEATURES)[number]
export type Features = Record<Feature, boolean>

export const ALL_ON: Features = Object.fromEntries(
  FEATURES.map((f) => [f, true])
) as Features

export function featuresFrom(m: unknown): Features {
  const given = m && typeof m === "object" ? (m as Record<string, unknown>) : {}
  return Object.fromEntries(
    FEATURES.map((f) => [f, given[f] !== false])
  ) as Features
}
