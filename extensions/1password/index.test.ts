import { createTestPluginApi } from "openclaw/plugin-sdk/plugin-test-api";
import { describe, expect, it, vi } from "vitest";
import plugin from "./index.js";

describe("1Password plugin entry", () => {
  it("registers the 1password CLI surface", () => {
    const registerCli = vi.fn();
    const api = createTestPluginApi({
      id: "1password",
      name: "1Password",
      source: "test",
      config: {},
      runtime: {} as never,
      registrationMode: "cli-metadata",
      registerCli,
    });

    plugin.register(api);

    expect(registerCli).toHaveBeenCalledTimes(1);
    expect(registerCli.mock.calls[0]?.[1]).toEqual({
      descriptors: [
        {
          name: "1password",
          description: "Manage the 1Password SecretRef provider integration",
          hasSubcommands: true,
        },
      ],
    });
  });
});
