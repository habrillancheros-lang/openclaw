// Verifies config merge patches reject prototype pollution inputs.
import { describe, it, expect } from "vitest";
import { allowConfigMergePatchBlockedObjectKey, applyMergePatch } from "./merge-patch.js";

describe("applyMergePatch prototype pollution guard", () => {
  it("ignores __proto__ keys in patch", () => {
    const base = { a: 1 };
    const patch = JSON.parse('{"__proto__": {"polluted": true}, "b": 2}');
    const result = applyMergePatch(base, patch) as Record<string, unknown>;
    expect(result.b).toBe(2);
    expect(result.a).toBe(1);
    expect(Object.hasOwn(result, "__proto__")).toBe(false);
    expect(result.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("ignores constructor key in patch", () => {
    const base = { a: 1 };
    const patch = { constructor: { polluted: true }, b: 2 };
    const result = applyMergePatch(base, patch) as Record<string, unknown>;
    expect(result.b).toBe(2);
    expect(Object.hasOwn(result, "constructor")).toBe(false);
  });

  it("ignores prototype key in patch", () => {
    const base = { a: 1 };
    const patch = { prototype: { polluted: true }, b: 2 };
    const result = applyMergePatch(base, patch) as Record<string, unknown>;
    expect(result.b).toBe(2);
    expect(Object.hasOwn(result, "prototype")).toBe(false);
  });

  it("ignores __proto__ in nested patches", () => {
    const base = { nested: { x: 1 } };
    const patch = JSON.parse('{"nested": {"__proto__": {"polluted": true}, "y": 2}}');
    const result = applyMergePatch(base, patch) as { nested: Record<string, unknown> };
    expect(result.nested.y).toBe(2);
    expect(result.nested.x).toBe(1);
    expect(Object.hasOwn(result.nested, "__proto__")).toBe(false);
    expect(result.nested.polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(["constructor", "prototype"] as const)(
    "allows %s only as a browser profile record key",
    (profileName) => {
      const result = applyMergePatch(
        { browser: { profiles: {} } },
        {
          browser: {
            profiles: {
              [profileName]: {
                cdpPort: 18801,
                color: "#0066CC",
                constructor: { polluted: true },
                prototype: { polluted: true },
              },
            },
          },
        },
        { allowBlockedObjectKey: allowConfigMergePatchBlockedObjectKey },
      ) as {
        browser?: { profiles?: Record<string, Record<string, unknown>> };
      };

      const profiles = result.browser?.profiles ?? {};
      expect(Object.hasOwn(profiles, profileName)).toBe(true);
      const profile = profiles[profileName];
      expect(profile?.cdpPort).toBe(18801);
      expect(Object.hasOwn(profile ?? {}, "constructor")).toBe(false);
      expect(Object.hasOwn(profile ?? {}, "prototype")).toBe(false);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    },
  );

  it.each(["constructor", "prototype"] as const)(
    "deletes %s browser profile record keys without allowing other paths",
    (profileName) => {
      const result = applyMergePatch(
        {
          browser: {
            profiles: {
              [profileName]: { cdpPort: 18801, color: "#0066CC" },
            },
          },
        },
        {
          [profileName]: { polluted: true },
          browser: {
            [profileName]: { polluted: true },
            profiles: {
              [profileName]: null,
            },
          },
        },
        { allowBlockedObjectKey: allowConfigMergePatchBlockedObjectKey },
      ) as {
        browser?: { profiles?: Record<string, unknown> };
      };

      expect(Object.hasOwn(result, profileName)).toBe(false);
      expect(Object.hasOwn(result.browser ?? {}, profileName)).toBe(false);
      expect(Object.hasOwn(result.browser?.profiles ?? {}, profileName)).toBe(false);
    },
  );
});
