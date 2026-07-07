// Widget gallery: browse a registry index and install a widget bundle (#101149).
//
// SECURITY — every network fetch here is the OPERATOR'S BROWSER fetching a remote
// URL, subject to the browser's CORS/mixed-content rules. The gateway NEVER
// fetches the registry or a bundle (that would be an SSRF surface); it only
// receives the ALREADY-FETCHED, size-capped bytes via `dashboard.widget.install`,
// which writes them as a `pending` widget behind the L5 approval gate + sandbox.
// Installing therefore never approves and never bypasses the sandbox.

import type { GatewayBrowserClient } from "../../api/gateway.ts";
import type { DashboardWidgetCapability } from "./types.ts";

/** Hard client-side cap on a fetched bundle; the gateway re-checks server-side. */
export const GALLERY_BUNDLE_MAX_BYTES = 512 * 1024;
const GALLERY_INDEX_MAX_BYTES = 256 * 1024;
const CUSTOM_WIDGET_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** One entry in a registry `index.json`. */
export type GalleryEntry = {
  name: string;
  description: string;
  /** Absolute URL of the widget bundle JSON (resolved against the index URL). */
  manifestUrl: string;
};

/** A fetched, shape-checked widget bundle ready to hand to the install RPC. */
export type GalleryBundle = {
  name: string;
  title: string;
  /** Capabilities the widget requests — surfaced BEFORE the operator installs/approves. */
  capabilities: DashboardWidgetCapability[];
  bindingIds: string[];
  /** The raw `widget.json` object (validated authoritatively server-side on install). */
  manifest: Record<string, unknown>;
  /** Logical file path → text content. */
  files: Record<string, string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

async function fetchTextCapped(url: string, maxBytes: number, label: string): Promise<string> {
  if (typeof fetch !== "function") {
    throw new Error("This browser cannot fetch the widget gallery.");
  }
  // credentials:"omit" — the registry is a third-party origin; never attach the
  // operator's gateway cookies to it.
  const res = await fetch(url, {
    method: "GET",
    credentials: "omit",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`${label} request failed (${res.status}).`);
  }
  const text = await res.text();
  if (byteLength(text) > maxBytes) {
    throw new Error(`${label} is too large (max ${Math.floor(maxBytes / 1024)} KB).`);
  }
  return text;
}

/**
 * Fetch and parse a registry `index.json` (CLIENT fetch). Accepts either a bare
 * array of entries or `{ widgets: [...] }`. Relative `manifestUrl`s resolve
 * against the index URL. Malformed entries are dropped rather than throwing.
 */
export async function fetchGalleryIndex(indexUrl: string): Promise<GalleryEntry[]> {
  const text = await fetchTextCapped(indexUrl, GALLERY_INDEX_MAX_BYTES, "The gallery index");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The gallery index is not valid JSON.");
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.widgets)
      ? parsed.widgets
      : null;
  if (!rawList) {
    throw new Error("The gallery index must be a list of widgets.");
  }
  const entries: GalleryEntry[] = [];
  for (const raw of rawList) {
    if (!isRecord(raw)) {
      continue;
    }
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const manifestUrlRaw = typeof raw.manifestUrl === "string" ? raw.manifestUrl.trim() : "";
    if (!CUSTOM_WIDGET_NAME_PATTERN.test(name) || !manifestUrlRaw) {
      continue;
    }
    let manifestUrl: string;
    try {
      manifestUrl = new URL(manifestUrlRaw, indexUrl).toString();
    } catch {
      continue;
    }
    entries.push({
      name,
      description: typeof raw.description === "string" ? raw.description : "",
      manifestUrl,
    });
  }
  return entries;
}

function readCapabilities(value: unknown): DashboardWidgetCapability[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (cap): cap is DashboardWidgetCapability => cap === "data:read" || cap === "prompt:send",
  );
}

function readBindingIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((binding) => (isRecord(binding) && typeof binding.id === "string" ? binding.id : null))
    .filter((id): id is string => id !== null);
}

/**
 * Fetch a widget bundle (CLIENT fetch) and shape-check it enough to preview and
 * hand to the install RPC. The bundle is `{ manifest, files }`; the manifest is
 * the widget's `widget.json` object. Enforces the 512 KB cap. Authoritative
 * manifest validation happens server-side in `installWidgetBundle`.
 */
export async function fetchWidgetBundle(bundleUrl: string): Promise<GalleryBundle> {
  const text = await fetchTextCapped(bundleUrl, GALLERY_BUNDLE_MAX_BYTES, "The widget bundle");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The widget bundle is not valid JSON.");
  }
  if (!isRecord(parsed) || !isRecord(parsed.manifest) || !isRecord(parsed.files)) {
    throw new Error("The widget bundle must be an object with `manifest` and `files`.");
  }
  const manifest = parsed.manifest;
  const name = typeof manifest.name === "string" ? manifest.name.trim() : "";
  if (!CUSTOM_WIDGET_NAME_PATTERN.test(name)) {
    throw new Error("The widget bundle manifest has an invalid name.");
  }
  const files: Record<string, string> = {};
  for (const [key, content] of Object.entries(parsed.files)) {
    if (typeof content !== "string") {
      throw new Error("Every widget bundle file must be text.");
    }
    files[key] = content;
  }
  return {
    name,
    title: typeof manifest.title === "string" ? manifest.title : name,
    capabilities: readCapabilities(manifest.capabilities),
    bindingIds: readBindingIds(manifest.bindings),
    manifest,
    files,
  };
}

/**
 * Install a fetched bundle via the gateway. Writes a `pending` registry entry
 * (never approved); the operator still approves through the L5 gate before the
 * widget mounts in its sandbox. Passes only the already-fetched bytes — no URL.
 */
export async function installGalleryWidget(
  client: GatewayBrowserClient | null,
  bundle: GalleryBundle,
): Promise<void> {
  if (!client) {
    throw new Error("Not connected.");
  }
  await client.request("dashboard.widget.install", {
    name: bundle.name,
    manifest: bundle.manifest,
    files: bundle.files,
  });
}
