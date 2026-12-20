const MAIN = 'main'
const FEATURES = ['reachBanner', 'needsYouBadge', 'securityVerdict', 'shareNotes', 'statusCause']
const MAIN_FEATURES = FEATURES.slice()

function hasFeature(edition, feature) {
  if (!FEATURES.includes(feature)) return false
  return (edition || MAIN) === MAIN ? MAIN_FEATURES.includes(feature) : true
}

function enabled(edition) {
  const out = {}
  for (const f of FEATURES) out[f] = hasFeature(edition, f)
  return out
}

const logLine = (edition) => 'features on: ' + (FEATURES.filter((f) => hasFeature(edition, f)).join(', ') || 'none')

module.exports = { MAIN, FEATURES, MAIN_FEATURES, hasFeature, enabled, logLine }
