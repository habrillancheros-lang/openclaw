// Model list result building resolves visible model catalogs for an agent and
// strips runtime-only provider params before sending the browse API payload.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import {
  resolveAgentDir,
  resolveAgentEffectiveModelPrimary,
  resolveAgentWorkspaceDir,
  resolveDefaultAgentId,
} from "../../agents/agent-scope.js";
import {
  loadAuthProfileStoreWithoutExternalProfiles,
  resolveAuthProfileOrder,
  type AuthProfileCredential,
  type AuthProfileStore,
} from "../../agents/auth-profiles.js";
import { DEFAULT_PROVIDER } from "../../agents/defaults.js";
import { hasRuntimeAvailableProviderAuth } from "../../agents/model-auth.js";
import {
  loadModelCatalogForBrowse,
  type ModelCatalogBrowseView,
} from "../../agents/model-catalog-browse.js";
import {
  isCodexRoutableOpenAIPlatformCatalogEntry,
  resolveVisibleModelCatalog,
} from "../../agents/model-catalog-visibility.js";
import type { ModelCatalogEntry } from "../../agents/model-catalog.types.js";
import { resolveCliRuntimeExecutionProvider } from "../../agents/model-runtime-aliases.js";
import { openAIProviderUsesCodexRuntimeByDefault } from "../../agents/openai-routing.js";
import { resolveDefaultAgentWorkspaceDir } from "../../agents/workspace.js";
import { getRuntimeConfigSourceSnapshot } from "../../config/config.js";
import type { ModelDefinitionConfig, ModelProviderConfig } from "../../config/types.models.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { isSecretRef } from "../../config/types.secrets.js";
import type { GatewayRequestContext } from "./types.js";

type ModelsListView = ModelCatalogBrowseView | "provider-config";
type ModelsListEntry = ModelCatalogEntry & { available?: boolean };
type ModelsListAvailability = boolean | undefined;
type ModelsListProviderAuthChecker = (
  provider: string,
  modelApi?: string,
) => ModelsListAvailability | Promise<ModelsListAvailability>;

let loggedSlowModelsListCatalog = false;
const OAUTH_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const OPENAI_CODEX_RESPONSES_API = "openai-chatgpt-responses";

// Unknown views are rejected by protocol validation first; this helper keeps the
// handler default explicit for older clients that omit the field.
function resolveModelsListView(params: Record<string, unknown>): ModelsListView {
  return typeof params.view === "string" ? (params.view as ModelsListView) : "default";
}

// Keep the wire projection aligned with ModelChoiceSchema. Runtime adapter,
// compatibility, and request-shaping details stay inside provider routing.
function toPublicModelsListEntry(entry: ModelCatalogEntry): ModelsListEntry {
  return {
    id: entry.id,
    name: entry.name,
    provider: entry.provider,
    ...(entry.alias !== undefined ? { alias: entry.alias } : {}),
    ...(entry.api !== undefined ? { api: entry.api } : {}),
    ...(entry.contextWindow !== undefined ? { contextWindow: entry.contextWindow } : {}),
    ...(entry.contextTokens !== undefined ? { contextTokens: entry.contextTokens } : {}),
    ...(entry.reasoning !== undefined ? { reasoning: entry.reasoning } : {}),
    ...(entry.input !== undefined ? { input: entry.input } : {}),
  };
}

function configuredProviderCatalogEntry(params: {
  provider: string;
  providerConfig: ModelProviderConfig;
  model: ModelDefinitionConfig;
}): ModelCatalogEntry {
  const entry: ModelCatalogEntry = {
    id: params.model.id,
    name: params.model.name || params.model.id,
    provider: params.provider,
    reasoning: params.model.reasoning,
    input: params.model.input,
  };
  const api = params.model.api ?? params.providerConfig.api;
  const contextWindow = params.model.contextWindow ?? params.providerConfig.contextWindow;
  const contextTokens = params.model.contextTokens ?? params.providerConfig.contextTokens;
  if (api) {
    entry.api = api;
  }
  if (contextWindow !== undefined) {
    entry.contextWindow = contextWindow;
  }
  if (contextTokens !== undefined) {
    entry.contextTokens = contextTokens;
  }
  if (params.model.params) {
    entry.params = params.model.params;
  }
  if (params.model.compat) {
    entry.compat = params.model.compat;
  }
  if (params.model.mediaInput) {
    entry.mediaInput = params.model.mediaInput;
  }
  return entry;
}

function buildProviderConfigModelCatalog(cfg: OpenClawConfig): ModelCatalogEntry[] {
  return Object.entries(cfg.models?.providers ?? {})
    .flatMap(([provider, providerConfig]) =>
      (providerConfig.models ?? []).map((model) =>
        configuredProviderCatalogEntry({ provider, providerConfig, model }),
      ),
    )
    .toSorted(
      (a, b) =>
        a.provider.localeCompare(b.provider) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
}

function createInFlightProviderAuthChecker(
  providerAuthChecker: ModelsListProviderAuthChecker,
): ModelsListProviderAuthChecker {
  const pending = new Map<string, Promise<ModelsListAvailability>>();
  return (provider, modelApi) => {
    const key = `${normalizeProviderId(provider)}\0${modelApi ?? ""}`;
    const cached = pending.get(key);
    if (cached) {
      return cached;
    }
    const next = Promise.resolve(providerAuthChecker(provider, modelApi));
    pending.set(key, next);
    return next;
  };
}

function hasLiteralSecret(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function hasAvailableEnvSecretRef(value: unknown): boolean {
  return isSecretRef(value) && value.source === "env" && hasLiteralSecret(process.env[value.id]);
}

function hasSecretRef(value: unknown): boolean {
  return isSecretRef(value);
}

function profileModeAllowedForModel(
  provider: string,
  modelApi: string | undefined,
  mode: AuthProfileCredential["type"],
  cfg: OpenClawConfig,
): boolean {
  return (
    normalizeProviderId(provider) !== "openai" ||
    modelApi === "openai-chatgpt-responses" ||
    (modelApi === undefined &&
      openAIProviderUsesCodexRuntimeByDefault({ provider, config: cfg })) ||
    mode === "api_key"
  );
}

function profileHasReadOnlyAvailableAuth(params: {
  credential: AuthProfileCredential;
  provider: string;
  modelApi?: string;
  cfg: OpenClawConfig;
  now: number;
}): ModelsListAvailability {
  if (
    !profileModeAllowedForModel(
      params.provider,
      params.modelApi,
      params.credential.type,
      params.cfg,
    )
  ) {
    return false;
  }
  if (params.credential.type === "api_key") {
    if (
      hasLiteralSecret(params.credential.key) ||
      hasAvailableEnvSecretRef(params.credential.keyRef)
    ) {
      return true;
    }
    return hasSecretRef(params.credential.keyRef) ? undefined : false;
  }
  if (params.credential.type === "token") {
    const hasCurrentToken =
      hasLiteralSecret(params.credential.token) ||
      hasAvailableEnvSecretRef(params.credential.tokenRef);
    if (hasCurrentToken) {
      return params.credential.expires === undefined || params.credential.expires > params.now;
    }
    return hasSecretRef(params.credential.tokenRef) ? undefined : false;
  }
  return (
    hasLiteralSecret(params.credential.access) &&
    params.credential.expires > params.now + OAUTH_REFRESH_MARGIN_MS
  );
}

function hasReadOnlyAvailableProfileAuth(params: {
  provider: string;
  modelApi?: string;
  cfg: OpenClawConfig;
  store: AuthProfileStore;
}): ModelsListAvailability {
  const now = Date.now();
  let sawUnknown = false;
  for (const profileId of resolveAuthProfileOrder({
    cfg: params.cfg,
    store: params.store,
    provider: params.provider,
  })) {
    const credential = params.store.profiles[profileId];
    if (!credential) {
      continue;
    }
    const available = profileHasReadOnlyAvailableAuth({
      credential,
      provider: params.provider,
      modelApi: params.modelApi,
      cfg: params.cfg,
      now,
    });
    if (available === true) {
      return true;
    }
    if (available === undefined) {
      sawUnknown = true;
    }
  }
  return sawUnknown ? undefined : false;
}

function createModelsListProviderAuthChecker(params: {
  cfg: OpenClawConfig;
  agentId: string;
  workspaceDir: string;
}): ModelsListProviderAuthChecker {
  const agentDir = resolveAgentDir(params.cfg, params.agentId);
  // Auth refreshes can be persisted by another CLI process while the gateway
  // keeps an older execution snapshot, so browse availability reads SQLite.
  const store = loadAuthProfileStoreWithoutExternalProfiles(agentDir, {
    allowKeychainPrompt: false,
  });
  return createInFlightProviderAuthChecker(
    (provider, modelApi) =>
      hasRuntimeAvailableProviderAuth({
        provider,
        modelApi,
        cfg: params.cfg,
        workspaceDir: params.workspaceDir,
        allowPluginSyntheticAuth: false,
      }) ||
      hasReadOnlyAvailableProfileAuth({
        provider,
        modelApi,
        cfg: params.cfg,
        store,
      }),
  );
}

async function resolveModelsListEntryAvailability(
  providerAuthChecker: ModelsListProviderAuthChecker,
  entry: ModelCatalogEntry,
  cfg: OpenClawConfig,
  agentId: string,
): Promise<ModelsListAvailability> {
  const primary = await providerAuthChecker(entry.provider, entry.api);
  if (primary === true) {
    return primary;
  }
  let available = primary;
  const runtimeProvider = resolveCliRuntimeExecutionProvider({
    provider: entry.provider,
    cfg,
    agentId,
    modelId: entry.id,
  });
  if (
    runtimeProvider &&
    normalizeProviderId(runtimeProvider) !== normalizeProviderId(entry.provider)
  ) {
    const runtimeAvailable = await providerAuthChecker(runtimeProvider);
    if (runtimeAvailable === true) {
      return true;
    }
    if (available === false && runtimeAvailable === undefined) {
      available = undefined;
    }
  }
  if (!isCodexRoutableOpenAIPlatformCatalogEntry(entry)) {
    return available;
  }
  const codexResponses = await providerAuthChecker(entry.provider, OPENAI_CODEX_RESPONSES_API);
  return codexResponses ?? available;
}

async function buildPublicModelsListEntry(params: {
  entry: ModelCatalogEntry;
  cfg: OpenClawConfig;
  agentId: string;
  providerAuthChecker?: ModelsListProviderAuthChecker;
}): Promise<ModelsListEntry> {
  const publicEntry = toPublicModelsListEntry(params.entry);
  if (!params.providerAuthChecker) {
    return publicEntry;
  }
  const available = await resolveModelsListEntryAvailability(
    params.providerAuthChecker,
    params.entry,
    params.cfg,
    params.agentId,
  );
  return {
    ...publicEntry,
    available: available ?? false,
  };
}

async function buildPublicModelsListEntries(params: {
  catalog: ModelCatalogEntry[];
  cfg: OpenClawConfig;
  agentId: string;
  workspaceDir: string;
}): Promise<ModelsListEntry[]> {
  const providerAuthChecker = createModelsListProviderAuthChecker(params);
  return await Promise.all(
    params.catalog.map((entry) =>
      buildPublicModelsListEntry({
        entry,
        cfg: params.cfg,
        agentId: params.agentId,
        providerAuthChecker,
      }),
    ),
  );
}

export async function buildModelsListResult(params: {
  context: GatewayRequestContext;
  agentId?: string;
  params: Record<string, unknown>;
  preloadedCatalog?: ModelCatalogEntry[];
}): Promise<{ models: ModelsListEntry[] }> {
  const cfg = params.context.getRuntimeConfig();
  const agentId = params.agentId ?? resolveDefaultAgentId(cfg);
  const workspaceDir = resolveAgentWorkspaceDir(cfg, agentId) ?? resolveDefaultAgentWorkspaceDir();
  const view = resolveModelsListView(params.params);
  if (view === "provider-config") {
    const sourceConfig = getRuntimeConfigSourceSnapshot() ?? cfg;
    return {
      models: await buildPublicModelsListEntries({
        catalog: buildProviderConfigModelCatalog(sourceConfig),
        cfg,
        agentId,
        workspaceDir,
      }),
    };
  }
  const catalog = await loadModelCatalogForBrowse({
    cfg,
    view,
    loadCatalog: async (loadParams) => {
      const readOnlyLoad = loadParams.readOnly ?? true;
      if (params.preloadedCatalog && readOnlyLoad) {
        return params.preloadedCatalog;
      }
      return await params.context.loadGatewayModelCatalog(loadParams);
    },
    onTimeout: (timeoutMs) => {
      if (loggedSlowModelsListCatalog) {
        return;
      }
      loggedSlowModelsListCatalog = true;
      params.context.logGateway.debug(
        `models.list continuing without model catalog after ${timeoutMs}ms`,
      );
    },
  });
  if (view === "all") {
    return {
      models: await buildPublicModelsListEntries({ catalog, cfg, agentId, workspaceDir }),
    };
  }
  const models = await resolveVisibleModelCatalog({
    cfg,
    catalog,
    defaultProvider: DEFAULT_PROVIDER,
    defaultModel: resolveAgentEffectiveModelPrimary(cfg, agentId),
    agentId,
    workspaceDir,
    view,
    runtimeAuthDiscovery: false,
  });
  return {
    models: await buildPublicModelsListEntries({
      catalog: models,
      cfg,
      agentId,
      workspaceDir,
    }),
  };
}
