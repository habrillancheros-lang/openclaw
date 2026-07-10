package ai.openclaw.app.ui.design

import ai.openclaw.app.GatewayAgentSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AgentAvatarTest {
  private fun agent(
    avatar: String? = null,
    avatarUrl: String? = null,
  ) = GatewayAgentSummary(id = "a", name = "Agent", emoji = null, avatar = avatar, avatarUrl = avatarUrl)

  @Test
  fun returnsBase64BodyFromDataImageUrl() {
    assertEquals("AAAB", agentAvatarBase64(agent(avatarUrl = "data:image/png;base64,AAAB")))
  }

  @Test
  fun prefersAvatarUrlOverAvatar() {
    val a = agent(avatar = "data:image/png;base64,RAW", avatarUrl = "data:image/png;base64,RESOLVED")
    assertEquals("RESOLVED", agentAvatarBase64(a))
  }

  @Test
  fun fallsBackToAvatarWhenAvatarUrlMissing() {
    assertEquals("BODY", agentAvatarBase64(agent(avatar = "data:image/jpeg;base64,BODY")))
  }

  @Test
  fun prefixIsCaseInsensitive() {
    assertEquals("BODY", agentAvatarBase64(agent(avatarUrl = "DATA:IMAGE/PNG;BASE64,BODY")))
  }

  @Test
  fun rejectsEmojiTextPathAndHttp() {
    assertNull(agentAvatarBase64(agent(avatar = "🦞")))
    assertNull(agentAvatarBase64(agent(avatar = "Agent Smith")))
    assertNull(agentAvatarBase64(agent(avatar = "avatars/a.png")))
    assertNull(agentAvatarBase64(agent(avatarUrl = "https://example.com/a.png")))
  }

  @Test
  fun rejectsNonBase64DataUrlAndBlank() {
    assertNull(agentAvatarBase64(agent(avatarUrl = "data:image/svg+xml,<svg></svg>")))
    assertNull(agentAvatarBase64(agent(avatarUrl = "data:image/png;base64,")))
    assertNull(agentAvatarBase64(agent(avatar = "   ")))
    assertNull(agentAvatarBase64(agent()))
  }
}
