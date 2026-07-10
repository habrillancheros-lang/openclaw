/**
 * Issue #99273 proof: explicit api:"openai-completions" config is
 * respected at BOTH the provider level and per-model level, while
 * catalog defaults still normalize to Responses.
 */
import { buildOpenAIProvider } from "../extensions/openai/openai-provider.js";

const provider = buildOpenAIProvider();
const catalogModel = {
  id: "gpt-5.5",
  name: "GPT 5.5",
  provider: "openai",
  api: "openai-completions",
  baseUrl: "https://api.openai.com/v1",
  input: ["text"],
  contextWindow: 1000000,
  maxTokens: 128000,
  cost: { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 0 },
};

const tests = [
  // normalizeResolvedModel — catalog default → Responses
  [
    () =>
      provider.normalizeResolvedModel?.({
        config: {},
        provider: "openai",
        modelId: "gpt-5.5",
        model: catalogModel,
      }),
    "openai-responses",
    "resolved: catalog → Responses",
  ],

  // normalizeResolvedModel — provider-level explicit completions
  [
    () =>
      provider.normalizeResolvedModel?.({
        config: { models: { providers: { openai: { api: "openai-completions" } } } },
        provider: "openai",
        modelId: "gpt-5.5",
        model: catalogModel,
      }),
    "openai-completions",
    "resolved: provider-level explicit completions",
  ],

  // normalizeResolvedModel — per-model explicit completions
  [
    () =>
      provider.normalizeResolvedModel?.({
        config: {
          models: {
            providers: { openai: { models: [{ id: "gpt-5.5", api: "openai-completions" }] } },
          },
        },
        provider: "openai",
        modelId: "gpt-5.5",
        model: catalogModel,
      }),
    "openai-completions",
    "resolved: per-model explicit completions",
  ],

  // normalizeTransport — catalog default → override to Responses
  [
    () =>
      provider.normalizeTransport?.({
        config: {},
        provider: "openai",
        modelId: "gpt-5.5",
        api: "openai-completions",
        baseUrl: "https://api.openai.com/v1",
      }),
    "openai-responses",
    "transport: catalog → Responses",
  ],

  // normalizeTransport — provider-level explicit → no override
  [
    () =>
      provider.normalizeTransport?.({
        config: { models: { providers: { openai: { api: "openai-completions" } } } },
        provider: "openai",
        modelId: "gpt-5.5",
        api: "openai-completions",
        baseUrl: "https://api.openai.com/v1",
      }),
    undefined,
    "transport: provider explicit → undefined",
  ],

  // normalizeTransport — per-model explicit → no override
  [
    () =>
      provider.normalizeTransport?.({
        config: {
          models: {
            providers: { openai: { models: [{ id: "gpt-5.5", api: "openai-completions" }] } },
          },
        },
        provider: "openai",
        modelId: "gpt-5.5",
        api: "openai-completions",
        baseUrl: "https://api.openai.com/v1",
      }),
    undefined,
    "transport: per-model explicit → undefined",
  ],
];

let pass = 0,
  fail = 0;
for (const [fn, want, label] of tests) {
  const result = fn();
  const gotApi = result === undefined ? undefined : (result?.api ?? result);
  const ok = gotApi === want;
  console.log(`[${ok ? "PASS" : "FAIL"}] ${label}: want=${String(want)} got=${String(gotApi)}`);
  if (ok) {
    pass++;
  } else {
    fail++;
  }
}
console.log(`\n${pass}/${pass + fail} passed`);
if (fail > 0) {
  process.exitCode = 1;
}
