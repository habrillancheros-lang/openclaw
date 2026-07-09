// Covers runtime snapshot writes produced by config IO.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  projectConfigOntoRuntimeSourceSnapshot,
  resetConfigRuntimeState,
  setRuntimeConfigSnapshotRefreshHandler,
  setRuntimeConfigSnapshot,
} from "./io.js";
import type { OpenClawConfig } from "./types.js";

function createSourceConfig(): OpenClawConfig {
  return {
    models: {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: { source: "env", provider: "default", id: "OPENAI_API_KEY" },
          models: [],
        },
      },
    },
  };
}

function createRuntimeConfig(): OpenClawConfig {
  return {
    models: {
      providers: {
        openai: {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-runtime-resolved", // pragma: allowlist secret
          models: [],
        },
      },
    },
  };
}

function resetRuntimeConfigState(): void {
  setRuntimeConfigSnapshotRefreshHandler(null);
  resetConfigRuntimeState();
}

describe("runtime config snapshot writes", () => {
  beforeEach(() => {
    resetRuntimeConfigState();
  });

  afterEach(() => {
    resetRuntimeConfigState();
  });

  it("skips source projection for non-runtime-derived configs", () => {
    const sourceConfig: OpenClawConfig = {
      ...createSourceConfig(),
      gateway: {
        auth: {
          mode: "token",
        },
      },
    };
    const runtimeConfig: OpenClawConfig = {
      ...createRuntimeConfig(),
      gateway: {
        auth: {
          mode: "token",
        },
      },
    };
    const independentConfig: OpenClawConfig = {
      models: {
        providers: {
          openai: {
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk-independent-config", // pragma: allowlist secret
            models: [],
          },
        },
      },
    };

    setRuntimeConfigSnapshot(runtimeConfig, sourceConfig);
    const projected = projectConfigOntoRuntimeSourceSnapshot(independentConfig);
    expect(projected).toBe(independentConfig);
  });

  it.each(["constructor", "prototype"] as const)(
    "preserves %s browser profile keys when projecting onto runtime source snapshots",
    (profileName) => {
      const sourceConfig: OpenClawConfig = {
        ...createSourceConfig(),
        browser: {
          profiles: {},
        },
      };
      const runtimeConfig: OpenClawConfig = {
        ...createRuntimeConfig(),
        browser: {
          profiles: {},
        },
      };
      const editedRuntimeConfig = {
        ...runtimeConfig,
        browser: {
          profiles: {
            [profileName]: {
              cdpPort: 18801,
              constructor: { polluted: true },
              prototype: { polluted: true },
            },
          },
        },
      } as unknown as OpenClawConfig;

      setRuntimeConfigSnapshot(runtimeConfig, sourceConfig);

      const projected = projectConfigOntoRuntimeSourceSnapshot(editedRuntimeConfig);
      const profiles = projected.browser?.profiles as Record<string, Record<string, unknown>>;
      const profile = profiles[profileName];

      expect(Object.hasOwn(profiles, profileName)).toBe(true);
      expect(profile?.cdpPort).toBe(18801);
      expect(Object.hasOwn(profile ?? {}, "constructor")).toBe(false);
      expect(Object.hasOwn(profile ?? {}, "prototype")).toBe(false);
    },
  );
});
