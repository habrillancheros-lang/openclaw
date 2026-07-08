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

  it("parses custom provider mappings", () => {
    expect(testing.parseProviderKeyMappings(["xai=op://openclaw/xAI/credential"])).toEqual([
      {
        providerId: "xai",
        secretId: "op://openclaw/xAI/credential",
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
});
