---
summary: "Resolve OpenClaw SecretRefs from 1Password with the bundled 1Password plugin"
title: "1Password"
read_when:
  - You want OpenClaw credentials to resolve from 1Password
  - You need a SecretRef provider backed by the 1Password CLI
  - You are configuring 1Password service account or Connect auth for OpenClaw
---

The bundled `1password` plugin adds a managed exec SecretRef provider that
resolves 1Password secret references through the official `op` CLI. OpenClaw
does not store the resolved secret in config. The Gateway runs the plugin
resolver at startup, reload, audit, and apply preflight time.

The plugin delegates authentication to `op`. For unattended Gateway service
deployments, use one of the non-interactive auth modes supported by
1Password:

- `OP_SERVICE_ACCOUNT_TOKEN`
- `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN` for 1Password Connect

## Requirements

- 1Password CLI v2 (`op`) installed on the host or container that runs the
  Gateway.
- `CLAW_1PASSWORD_OP` set to the absolute CLI path. The resolver does not
  search `PATH` while handling credentials.
- 1Password auth environment available to the Gateway service.

Bundled means OpenClaw includes the SecretRef resolver plugin. It does not mean
the OpenClaw runtime image includes the 1Password CLI. The CLI is external
software and must be present in the same runtime environment where the Gateway
runs.

For non-container deployments, install the official 1Password CLI v2 on the
Gateway host and make sure the service can execute it:

```bash
op --version
export CLAW_1PASSWORD_OP="$(command -v op)"
```

For containerized deployments, either build an OpenClaw image that also installs
the Linux `op` binary, or stage/mount a Linux `op` binary into the running
container. Set `CLAW_1PASSWORD_OP` to the absolute path inside the container.
The auth environment variables must be present in the Gateway service process,
not only in the shell that edits config.

## Status

Check the provider config and runtime environment without printing secret
values:

```bash
openclaw 1password status
openclaw 1password status --json
```

## Configure with the CLI

Generate a secrets apply plan for common model provider keys:

```bash
openclaw 1password setup \
  --anthropic-id op://openclaw/Anthropic/credential \
  --openrouter-id op://openclaw/OpenRouter/credential
```

Then enable the plugin, apply, and reload:

```bash
openclaw plugins enable 1password
openclaw secrets apply --from /tmp/openclaw-1password-secrets-*.json --dry-run --allow-exec
openclaw secrets apply --from /tmp/openclaw-1password-secrets-*.json --allow-exec
openclaw secrets reload
```

Use `--provider-key <provider=id>` for any model provider id:

```bash
openclaw 1password setup \
  --provider-key xai=op://openclaw/xAI/credential
```

Use `--target <path=id>` for any known SecretRef target path:

```bash
openclaw 1password setup \
  --target channels.telegram.botToken=op://openclaw/Telegram/botToken \
  --target models.providers.openai.headers.x-api-key=op://openclaw/OpenAI/proxyKey \
  --target auth-profiles:main:profiles.openai.key=op://openclaw/OpenAI/credential
```

Bare target paths apply to `openclaw.json`. Use
`auth-profiles:<agentId>:<path>` for existing `auth-profiles.json` targets.
The target path must be a registered OpenClaw SecretRef target. The setup
command does not create arbitrary named secrets in OpenClaw; 1Password remains
the secret store, and OpenClaw stores SecretRefs only on supported config
fields.

## Manual Configure

Enable the bundled plugin and configure a provider that points to the managed
integration:

```json5
{
  plugins: {
    entries: {
      "1password": {
        enabled: true,
      },
    },
  },
  secrets: {
    providers: {
      onepassword: {
        source: "exec",
        pluginIntegration: {
          pluginId: "1password",
          integrationId: "onepassword",
        },
      },
    },
  },
}
```

If your config uses `plugins.allow`, include `1password` there too:

```json5
{
  plugins: {
    allow: ["1password"],
    entries: {
      "1password": {
        enabled: true,
      },
    },
  },
}
```

Use a native 1Password secret reference as the SecretRef id:

```json5
{
  models: {
    providers: {
      openrouter: {
        apiKey: {
          source: "exec",
          provider: "onepassword",
          id: "op://Engineering/OpenRouter/apiKey",
        },
      },
    },
  },
}
```

The resolver also accepts shorthand ids:

```text
<vault>/<item>/<field>
<vault>/<item>/<section>/<field>
```

If `CLAW_1PASSWORD_VAULT` is set, it also accepts:

```text
<item>/<field>
```

## Service Account Auth

Set `OP_SERVICE_ACCOUNT_TOKEN` in the Gateway environment:

```bash
export OP_SERVICE_ACCOUNT_TOKEN=replace-with-1password-service-account-token
```

Then verify the SecretRef:

```bash
openclaw secrets audit --allow-exec
```

Service account access is controlled in 1Password. Grant the service account
only the vaults and item permissions required by the configured SecretRefs.

## Connect Auth

For 1Password Connect, set both Connect variables in the Gateway environment:

```bash
export OP_CONNECT_HOST=https://connect.example.com
export OP_CONNECT_TOKEN=replace-with-connect-token
```

Then verify the SecretRef:

```bash
openclaw secrets audit --allow-exec
```

## Troubleshooting

If resolution fails with a missing CLI error, install `op` on the Gateway host
and set `CLAW_1PASSWORD_OP` to its absolute path.

If `op` works in your interactive shell but OpenClaw cannot resolve the
SecretRef, check the Gateway service environment. Service managers, containers,
and remote hosts do not automatically inherit your shell variables.

If a shorthand id fails, use a full native `op://<vault>/<item>/<field>`
reference first. That keeps 1Password naming and escaping behavior explicit.

## Related

- [Secrets management](/gateway/secrets)
- [SecretRef Credential Surface](/reference/secretref-credential-surface)
- [Plugin inventory](/plugins/plugin-inventory)
