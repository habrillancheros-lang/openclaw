import { describe, expect, it } from "vitest";
import { testing } from "./cli.js";

describe("1Password CLI helpers", () => {
  it("builds a secrets apply plan for model provider API keys", () => {
    const plan = testing.buildPlan({
      providerAlias: "onepassword",
      providerConfig: testing.buildProviderConfig(),
      providerSecrets: [
        {
          providerId: "anthropic",
          secretId: "op://openclaw/Anthropic/credential",
        },
        {
          providerId: "openrouter",
          secretId: "openclaw/OpenRouter/credential",
        },
      ],
    });

    expect(plan.providerUpserts.onepassword).toEqual({
      source: "exec",
      pluginIntegration: {
        pluginId: "1password",
        integrationId: "onepassword",
      },
    });
    expect(plan.targets).toEqual([
      {
        type: "models.providers.apiKey",
        path: "models.providers.anthropic.apiKey",
        pathSegments: ["models", "providers", "anthropic", "apiKey"],
        providerId: "anthropic",
        ref: {
          source: "exec",
          provider: "onepassword",
          id: "op://openclaw/Anthropic/credential",
        },
      },
      {
        type: "models.providers.apiKey",
        path: "models.providers.openrouter.apiKey",
        pathSegments: ["models", "providers", "openrouter", "apiKey"],
        providerId: "openrouter",
        ref: {
          source: "exec",
          provider: "onepassword",
          id: "openclaw/OpenRouter/credential",
        },
      },
    ]);
  });

  it("builds a secrets apply plan for arbitrary known openclaw secret targets", () => {
    const plan = testing.buildPlan({
      providerAlias: "onepassword",
      providerConfig: testing.buildProviderConfig(),
      providerSecrets: [],
      configTargetSecrets: testing.parseConfigTargetMappings([
        "channels.telegram.botToken=op://openclaw/Telegram/botToken",
        "models.providers.openai.headers.x-api-key=op://openclaw/OpenAI/proxyKey",
        "auth-profiles:main:profiles.openai.key=op://openclaw/OpenAI/credential",
      ]),
    });

    expect(plan.targets).toEqual([
      {
        type: "channels.telegram.botToken",
        path: "channels.telegram.botToken",
        pathSegments: ["channels", "telegram", "botToken"],
        ref: {
          source: "exec",
          provider: "onepassword",
          id: "op://openclaw/Telegram/botToken",
        },
      },
      {
        type: "models.providers.headers",
        path: "models.providers.openai.headers.x-api-key",
        pathSegments: ["models", "providers", "openai", "headers", "x-api-key"],
        providerId: "openai",
        ref: {
          source: "exec",
          provider: "onepassword",
          id: "op://openclaw/OpenAI/proxyKey",
        },
      },
      {
        type: "auth-profiles.api_key.key",
        path: "profiles.openai.key",
        pathSegments: ["profiles", "openai", "key"],
        agentId: "main",
        ref: {
          source: "exec",
          provider: "onepassword",
          id: "op://openclaw/OpenAI/credential",
        },
      },
    ]);
  });

  it("parses custom provider mappings", () => {
    expect(testing.parseProviderKeyMappings(["xai=op://openclaw/xAI/credential"])).toEqual([
      {
        providerId: "xai",
        secretId: "op://openclaw/xAI/credential",
      },
    ]);
  });

  it("accepts native 1Password refs with spaces and encoded selectors", () => {
    expect(
      testing.parseProviderKeyMappings([
        "openai=op://Personal/OpenClaw QA API Key/password?attribute=value%20one",
      ]),
    ).toEqual([
      {
        providerId: "openai",
        secretId: "op://Personal/OpenClaw QA API Key/password?attribute=value%20one",
      },
    ]);
  });

  it("parses config target mappings", () => {
    expect(
      testing.parseConfigTargetMappings([
        "channels.telegram.botToken=op://openclaw/Telegram/botToken",
        "auth-profiles:main:profiles.openai.key=op://openclaw/OpenAI/credential",
      ]),
    ).toEqual([
      {
        path: "channels.telegram.botToken",
        secretId: "op://openclaw/Telegram/botToken",
      },
      {
        path: "profiles.openai.key",
        agentId: "main",
        secretId: "op://openclaw/OpenAI/credential",
      },
    ]);
  });

  it("rejects duplicate model providers", () => {
    expect(() =>
      testing.collectProviderSecrets({
        openaiId: "op://openclaw/OpenAI/credential",
        providerKey: ["openai=op://openclaw/OpenAI/other"],
      }),
    ).toThrow("Duplicate model provider id in 1Password setup: openai");
  });

  it("rejects traversal segments in SecretRef ids", () => {
    expect(() => testing.parseProviderKeyMappings(["openai=op://openclaw/../credential"])).toThrow(
      "Invalid --provider-key openai 1Password SecretRef id",
    );
  });

  it("rejects ids outside the shared exec SecretRef grammar", () => {
    for (const id of ["/absolute/path", "op://openclaw\\OpenAI\\credential", "op://vault/clé"]) {
      expect(() => testing.parseProviderKeyMappings([`openai=${id}`])).toThrow(
        "Invalid --provider-key openai 1Password SecretRef id",
      );
    }
  });

  it("rejects unsupported config target paths", () => {
    expect(() =>
      testing.createConfigSecretTarget({
        providerAlias: "onepassword",
        path: "secrets.github_pat",
        secretId: "op://openclaw/GitHub/pat",
      }),
    ).toThrow("Unknown or unsupported 1Password setup target path: secrets.github_pat");
  });

  it("rejects duplicate config target paths", () => {
    expect(() =>
      testing.buildPlan({
        providerAlias: "onepassword",
        providerConfig: testing.buildProviderConfig(),
        providerSecrets: [
          {
            providerId: "openai",
            secretId: "op://openclaw/OpenAI/credential",
          },
        ],
        configTargetSecrets: [
          {
            path: "models.providers.openai.apiKey",
            secretId: "op://openclaw/OpenAI/other",
          },
        ],
      }),
    ).toThrow("Duplicate secret target path in 1Password setup: models.providers.openai.apiKey");
  });
});
