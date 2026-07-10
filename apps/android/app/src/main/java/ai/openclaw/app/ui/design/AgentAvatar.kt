package ai.openclaw.app.ui.design

import ai.openclaw.app.GatewayAgentSummary
import ai.openclaw.app.ui.chat.rememberBase64ImageState
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp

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

/**
 * Renders the agent avatar image when [avatarBase64] decodes, else [fallback].
 * The decoder is called unconditionally (empty string when no avatar) so the
 * composable slot table stays stable across recompositions.
 */
@Composable
internal fun ClawAgentAvatar(
  avatarBase64: String?,
  size: Dp,
  shape: Shape = CircleShape,
  fallback: @Composable () -> Unit,
) {
  val state = rememberBase64ImageState(avatarBase64 ?: "")
  val image = if (avatarBase64.isNullOrEmpty()) null else state.image
  if (image != null) {
    Image(
      bitmap = image,
      contentDescription = null,
      modifier = Modifier.size(size).clip(shape),
      contentScale = ContentScale.Crop,
    )
  } else {
    fallback()
  }
}
