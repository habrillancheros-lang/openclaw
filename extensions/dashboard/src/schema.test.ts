import { describe, expect, it } from "vitest";
import { DEFAULT_DASHBOARD_WORKSPACE } from "./default-workspace.js";
import { validateWorkspaceDoc, type WorkspaceDoc } from "./schema.js";

function validDoc(): WorkspaceDoc {
  return structuredClone(DEFAULT_DASHBOARD_WORKSPACE);
}

function expectInvalid(mutator: (doc: WorkspaceDoc) => void, message: string) {
  const doc = validDoc();
  mutator(doc);

  expect(() => validateWorkspaceDoc(doc)).toThrow(message);
}

describe("dashboard workspace schema", () => {
  it("accepts the default workspace seed", () => {
    expect(validateWorkspaceDoc(validDoc())).toEqual(validDoc());
  });

  it("rejects invalid tab slugs", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.slug = "Bad Slug";
    }, "tabs[0].slug");
  });

  it("rejects duplicate tab slugs", () => {
    expectInvalid((doc) => {
      doc.tabs.push({ ...structuredClone(doc.tabs[0]!), title: "Duplicate" });
    }, "duplicate tab slug");
  });

  it("rejects widget grid overflow", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.grid = { x: 10, y: 0, w: 3, h: 2 };
    }, "x + w");
  });

  it("rejects invalid widget kinds", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.kind = "builtin:unknown";
    }, "widgets[0].kind");
  });

  it("rejects invalid binding unions", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        bad: { source: "command", value: "date" } as never,
      };
    }, "bindings.bad.source");
  });

  it("rejects non-allowlisted rpc binding methods at write time", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        sessions: { source: "rpc", method: "config.get" },
      };
    }, "bindings.sessions.method is not allowlisted");
  });

  it("rejects tabs and widgets over the caps", () => {
    expectInvalid((doc) => {
      doc.tabs = Array.from({ length: 33 }, (_, index) => ({
        ...structuredClone(doc.tabs[0]!),
        slug: `tab-${index}`,
      }));
    }, "tabs must contain at most 32 entries");

    expectInvalid((doc) => {
      doc.tabs[0]!.widgets = Array.from({ length: 25 }, (_, index) => ({
        ...structuredClone(doc.tabs[0]!.widgets[0]!),
        id: `w_${index}`,
      }));
    }, "widgets must contain at most 24 entries");
  });

  it("rejects invalid createdBy provenance", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.createdBy = "robot" as never;
    }, "createdBy");
  });

  it("accepts stream bindings on allowlisted event channels", () => {
    const doc = validDoc();
    doc.tabs[0]!.widgets[0]!.bindings = {
      live: { source: "stream", event: "presence", pointer: "/online" },
    };
    expect(() => validateWorkspaceDoc(doc)).not.toThrow();
  });

  it("rejects stream bindings on non-allowlisted event channels", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        live: { source: "stream", event: "evil.channel" } as never,
      };
    }, "bindings.live.event is not allowlisted");
  });

  it("accepts computed bindings for every whitelisted op", () => {
    for (const op of ["sum", "avg", "min", "max", "last", "count"]) {
      const doc = validDoc();
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op, inputs: ["a", "b"] } as never,
        a: { source: "static", value: 1 },
        b: { source: "static", value: 2 },
      };
      expect(() => validateWorkspaceDoc(doc)).not.toThrow();
    }
    for (const [op, arg] of [
      ["pick", "/nested/value"],
      ["format", "{0} of {1}"],
    ]) {
      const doc = validDoc();
      doc.tabs[0]!.widgets[0]!.bindings = {
        derived: { source: "computed", op, inputs: ["a"], arg } as never,
        a: { source: "static", value: 1 },
      };
      expect(() => validateWorkspaceDoc(doc)).not.toThrow();
    }
  });

  it("rejects unknown computed ops", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "eval", inputs: ["a"] } as never,
        a: { source: "static", value: 1 },
      };
    }, "bindings.total.op is not a valid computed op");
  });

  it("rejects malformed computed inputs (empty + non-string)", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: [] } as never,
      };
    }, "bindings.total.inputs must contain 1 to 32 entries");

    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: [{ nope: true }] } as never,
        a: { source: "static", value: 1 },
      };
    }, "bindings.total.inputs[0] is invalid");
  });

  it("requires arg for pick/format and forbids it elsewhere", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        derived: { source: "computed", op: "pick", inputs: ["a"] } as never,
        a: { source: "static", value: 1 },
      };
    }, "bindings.derived.arg is required for the pick op");

    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: ["a"], arg: "x" } as never,
        a: { source: "static", value: 1 },
      };
    }, "bindings.total.arg is not allowed for the sum op");
  });

  it("rejects computed inputs that reference unknown or computed siblings (cycle policy)", () => {
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: ["missing"] } as never,
      };
    }, "references unknown binding: missing");

    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: ["mid"] } as never,
        mid: { source: "computed", op: "sum", inputs: ["a"] } as never,
        a: { source: "static", value: 1 },
      };
    }, "may not reference another computed binding: mid");

    // Direct self-reference is the degenerate cycle — also rejected.
    expectInvalid((doc) => {
      doc.tabs[0]!.widgets[0]!.bindings = {
        total: { source: "computed", op: "sum", inputs: ["total"] } as never,
      };
    }, "may not reference another computed binding: total");
  });
});
