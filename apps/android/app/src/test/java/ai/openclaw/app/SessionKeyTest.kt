package ai.openclaw.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SessionKeyTest {
  @Test
  fun buildOpenClawAppSessionKeyUsesStableDeviceScopedSuffix() {
    val key = buildOpenClawAppSessionKey(deviceId = "1234567890abcdef", agentId = "ops")

    assertEquals("agent:ops:openclaw-app-1234567890ab", key)
  }

  @Test
  fun buildOpenClawAppSessionKeyDefaultsToMainAgent() {
    val key = buildOpenClawAppSessionKey(deviceId = "1234567890abcdef", agentId = " ")

    assertEquals("agent:main:openclaw-app-1234567890ab", key)
  }

  @Test
  fun buildOpenClawAppSessionLabelIncludesDeviceDisplayName() {
    assertEquals("OpenClaw App", buildOpenClawAppSessionLabel(null))
    assertEquals("OpenClaw App · Pixel", buildOpenClawAppSessionLabel(" Pixel "))
  }

  @Test
  fun buildOpenClawAppSessionCreateKeyScopesStableAppSessionPerGateway() {
    val sessionKey = buildOpenClawAppSessionKey(deviceId = "1234567890abcdef", agentId = "ops")

    assertEquals(
      OpenClawAppSessionCreateKey(sessionKey, "gateway-a"),
      buildOpenClawAppSessionCreateKey(sessionKey, "gateway-a"),
    )
    assertEquals(
      OpenClawAppSessionCreateKey(sessionKey, "gateway-b"),
      buildOpenClawAppSessionCreateKey(sessionKey, "gateway-b"),
    )
  }

  @Test
  fun buildOpenClawAppSessionCreateKeyRejectsBlankInputs() {
    assertNull(buildOpenClawAppSessionCreateKey(" ", "gateway-a"))
    assertNull(buildOpenClawAppSessionCreateKey("agent:ops:openclaw-app-1234567890ab", " "))
  }

  @Test
  fun resolveAgentIdFromMainSessionKeyParsesCanonicalAgentKey() {
    assertEquals("ops", resolveAgentIdFromMainSessionKey("agent:ops:main"))
    assertNull(resolveAgentIdFromMainSessionKey("global"))
  }
}
