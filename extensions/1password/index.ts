import { definePluginEntry, type OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

export default definePluginEntry({
  id: "1password",
  name: "1Password",
  description: "1Password SecretRef provider integration.",
  register(api: OpenClawPluginApi) {
    // Secret provider integration is declared in openclaw.plugin.json.
    api.registerCli(
      async ({ program, config }) => {
        const { registerOnePasswordCommands } = await import("./src/cli.js");
        registerOnePasswordCommands({ program, config });
      },
      {
        descriptors: [
          {
            name: "1password",
            description: "Manage the 1Password SecretRef provider integration",
            hasSubcommands: true,
          },
        ],
      },
    );
  },
});
