package ai.openclaw.app.ui.design

import ai.openclaw.app.GatewayAgentSummary

private val DATA_IMAGE_BASE64_PREFIX =
  Regex("^data:image/[^;,]+;base64,", RegexOption.IGNORE_CASE)

/** Returns the base64 body of a renderable data:image avatar, else null. */
fun agentAvatarBase64(agent: GatewayAgentSummary): String? {
  val candidate =
    agent.avatarUrl?.trim()?.takeIf { it.isNotEmpty() }
      ?: agent.avatar?.trim()?.takeIf { it.isNotEmpty() }
      ?: return null
  val match = DATA_IMAGE_BASE64_PREFIX.find(candidate) ?: return null
  return candidate.substring(match.range.last + 1).trim().takeIf { it.isNotEmpty() }
}
