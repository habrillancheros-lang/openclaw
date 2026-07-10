// Browser tests cover pw tools core.interactions.navigation guard plugin behavior.
import { describe, expect, it, vi } from "vitest";
import {
  getPwToolsCoreNavigationGuardMocks,
  getPwToolsCoreSessionMocks,
  installPwToolsCoreTestHooks,
  setPwToolsCoreCurrentPage,
  setPwToolsCoreCurrentRefLocator,
} from "./pw-tools-core.test-harness.js";

installPwToolsCoreTestHooks();
const mod = await import("./pw-tools-core.js");

function createMutableFrame(initialUrl: string) {
  let currentUrl = initialUrl;
  return {
    frame: {
      url: vi.fn(() => currentUrl),
    },
    setUrl: (nextUrl: string) => {
      currentUrl = nextUrl;
    },
  };
}

describe("pw-tools-core interaction navigation guard", () => {
  it("waits for the grace window before completing a successful non-navigating click", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      const click = vi.fn(async () => {});
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => "http://127.0.0.1:9222/json/version"),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const completion = vi.fn();
      const task = mod
        .clickViaPlaywright({
          cdpUrl: "http://127.0.0.1:18792",
          targetId: "T1",
          ref: "1",
          ssrfPolicy: { allowPrivateNetwork: false },
        })
        .then(completion);

      await vi.advanceTimersByTimeAsync(0);
      expect(completion).not.toHaveBeenCalled();
      expect(listeners.size).toBe(1);
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(250);
      await task;
      expect(completion).toHaveBeenCalledTimes(1);
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs the post-click navigation guard when navigation starts shortly after the click resolves", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:9222/json/list";
          for (const listener of listeners) {
            listener();
          }
        }, 10);
      });
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const completion = vi.fn();
      const task = mod
        .clickViaPlaywright({
          cdpUrl: "http://127.0.0.1:18792",
          targetId: "T1",
          ref: "1",
          ssrfPolicy: { allowPrivateNetwork: false },
        })
        .then(completion);

      await vi.advanceTimersByTimeAsync(0);
      expect(completion).not.toHaveBeenCalled();
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10);
      await task;
      expect(completion).toHaveBeenCalledTimes(1);

      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs the post-select navigation guard when navigation starts shortly after the select resolves", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "https://example.com/form";
      const selectOption = vi.fn(async () => {
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:9222/private-target";
          for (const listener of listeners) {
            listener();
          }
        }, 10);
      });
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ selectOption });
      setPwToolsCoreCurrentPage(page);

      const task = mod.selectOptionViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        values: ["go"],
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(10);
      await task;

      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks subframe navigations before a later main-frame navigation", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "https://example.com/embed" };
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener(subframe);
          }
        }, 10);
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:9222/json/list";
          for (const listener of listeners) {
            listener(mainFrame);
          }
        }, 20);
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(10);
      expect(listeners.size).toBe(1);
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).not.toHaveBeenCalled();
      expect(
        getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed,
      ).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(10);
      await task;

      expect(
        getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed,
      ).toHaveBeenCalledWith({
        ssrfPolicy: { allowPrivateNetwork: false },
        url: "https://example.com/embed",
      });
      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks subframe-only navigation to a private URL during the post-action grace window", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "http://169.254.169.254/latest/meta-data/" };
      const click = vi.fn(async () => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener(subframe);
          }
        }, 10);
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => "https://attacker.example.com/page"),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const blocked = new Error("SSRF blocked: private network");
      getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed.mockRejectedValueOnce(
        blocked,
      );

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("SSRF blocked: private network");

      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(240);
      await rejection;
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("snapshots delayed subframe URLs before later rewrites make them look safe", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = createMutableFrame("http://169.254.169.254/latest/meta-data/");
      const click = vi.fn(async () => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener(subframe.frame);
          }
        }, 10);
        setTimeout(() => {
          subframe.setUrl("https://example.com/embed");
        }, 20);
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => "https://attacker.example.com/page"),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(20);
      await vi.advanceTimersByTimeAsync(230);
      await task;

      expect(
        getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed,
      ).toHaveBeenCalledWith({
        ssrfPolicy: { allowPrivateNetwork: false },
        url: "http://169.254.169.254/latest/meta-data/",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("still quarantines the main frame when a delayed subframe block fires first", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "http://169.254.169.254/latest/meta-data/" };
      let currentUrl = "https://attacker.example.com/page";
      const click = vi.fn(async () => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener(subframe);
          }
        }, 10);
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:8080/internal";
          for (const listener of listeners) {
            listener(mainFrame);
          }
        }, 20);
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const subframeBlocked = new Error("subframe blocked");
      const mainFrameBlocked = new Error("main frame blocked");
      getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed.mockRejectedValueOnce(
        subframeBlocked,
      );
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockRejectedValueOnce(
        mainFrameBlocked,
      );

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("main frame blocked");

      await vi.advanceTimersByTimeAsync(20);
      await rejection;
      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not stop watching for a later main-frame navigation after a harmless subframe hop", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "about:blank" };
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {
        setTimeout(() => {
          for (const listener of listeners) {
            listener(subframe);
          }
        }, 10);
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:9222/json/list";
          for (const listener of listeners) {
            listener(mainFrame);
          }
        }, 20);
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(20);
      await task;

      expect(
        getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed,
      ).not.toHaveBeenCalled();
      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks delayed subframe navigations in the action-error recovery path", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "http://169.254.169.254/latest/meta-data/" };
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        evaluate: vi.fn(async () => {
          setTimeout(() => {
            for (const listener of listeners) {
              listener(subframe);
            }
          }, 10);
          throw new Error("evaluate failed");
        }),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => "https://attacker.example.com/page"),
      };
      setPwToolsCoreCurrentPage(page);

      const blocked = new Error("SSRF blocked: private network");
      getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed.mockRejectedValueOnce(
        blocked,
      );

      const task = mod.evaluateViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        fn: "() => 1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("SSRF blocked: private network");

      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(240);
      await rejection;
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).toHaveBeenCalledTimes(1);
      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mock
          .invocationCallOrder[0],
      ).toBeLessThan(page.evaluate.mock.invocationCallOrder[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("snapshots subframe URLs observed during the action before they change", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = createMutableFrame("http://169.254.169.254/latest/meta-data/");
      const click = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              for (const listener of listeners) {
                listener(subframe.frame);
              }
            }, 10);
            setTimeout(() => {
              subframe.setUrl("https://example.com/embed");
            }, 20);
            setTimeout(resolve, 30);
          }),
      );
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => "https://attacker.example.com/page"),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(30);
      await vi.advanceTimersByTimeAsync(250);
      await task;

      expect(
        getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed,
      ).toHaveBeenCalledWith({
        ssrfPolicy: { allowPrivateNetwork: false },
        url: "http://169.254.169.254/latest/meta-data/",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("still quarantines the main frame when an in-flight subframe block fires first", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      const subframe = { url: () => "http://169.254.169.254/latest/meta-data/" };
      let currentUrl = "https://attacker.example.com/page";
      const click = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(() => {
              for (const listener of listeners) {
                listener(subframe);
              }
            }, 10);
            setTimeout(() => {
              currentUrl = "http://127.0.0.1:8080/internal";
              for (const listener of listeners) {
                listener(mainFrame);
              }
            }, 20);
            setTimeout(resolve, 30);
          }),
      );
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const subframeBlocked = new Error("subframe blocked");
      const mainFrameBlocked = new Error("main frame blocked");
      getPwToolsCoreNavigationGuardMocks().assertBrowserNavigationResultAllowed.mockRejectedValueOnce(
        subframeBlocked,
      );
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockRejectedValueOnce(
        mainFrameBlocked,
      );

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("main frame blocked");

      await vi.advanceTimersByTimeAsync(30);
      await rejection;
      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("deduplicates delayed navigation guards across repeated successful interactions", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {});
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const first = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.size).toBe(1);

      const second = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(listeners.size).toBe(1);

      currentUrl = "http://127.0.0.1:9222/json/list";
      for (const listener of Array.from(listeners)) {
        listener();
      }
      await vi.advanceTimersByTimeAsync(0);
      await Promise.all([first, second]);

      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).toHaveBeenCalledTimes(1);
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates blocked delayed navigation instead of reporting click success", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {
        setTimeout(() => {
          currentUrl = "http://127.0.0.1:9222/private-target";
          for (const listener of listeners) {
            listener();
          }
        }, 10);
      });
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      const blocked = new Error("blocked delayed interaction navigation");
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockRejectedValueOnce(
        blocked,
      );

      const task = mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("blocked delayed interaction navigation");

      await vi.advanceTimersByTimeAsync(10);
      await rejection;
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs the post-click navigation guard with the resolved SSRF policy", async () => {
    const click = vi.fn(async () => {});
    const page = {
      url: vi
        .fn()
        .mockReturnValueOnce("http://127.0.0.1:9222/json/version")
        .mockReturnValue("http://127.0.0.1:9222/json/list"),
    };
    setPwToolsCoreCurrentRefLocator({ click });
    setPwToolsCoreCurrentPage(page);

    const blocked = new Error("blocked interaction navigation");
    getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockRejectedValueOnce(blocked);

    await expect(
      mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        ssrfPolicy: { allowPrivateNetwork: false },
      }),
    ).rejects.toThrow("blocked interaction navigation");

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      response: null,
      ssrfPolicy: { allowPrivateNetwork: false },
      targetId: "T1",
    });
  });

  it("skips interaction navigation guards when no explicit SSRF policy is provided", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<(frame: object) => void>();
      const mainFrame = {};
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const click = vi.fn(async () => {
        currentUrl = "http://127.0.0.1:9222/json/list";
        for (const listener of listeners) {
          listener(mainFrame);
        }
      });
      const page = {
        mainFrame: vi.fn(() => mainFrame),
        on: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: (frame: object) => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator({ click });
      setPwToolsCoreCurrentPage(page);

      await mod.clickViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
      });
      await vi.runAllTimersAsync();

      expect(page.on).not.toHaveBeenCalled();
      expect(page.off).not.toHaveBeenCalled();
      expect(
        getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely,
      ).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs the post-evaluate navigation guard after page evaluation", async () => {
    const page = {
      evaluate: vi.fn(async () => "ok"),
      url: vi
        .fn()
        .mockReturnValueOnce("http://127.0.0.1:9222/json/version")
        .mockReturnValue("http://127.0.0.1:9222/json/list"),
    };
    setPwToolsCoreCurrentPage(page);

    const result = await mod.evaluateViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      fn: "() => location.href = 'http://127.0.0.1:9222/json/version'",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(result).toBe("ok");
    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      response: null,
      ssrfPolicy: { allowPrivateNetwork: false },
      targetId: "T1",
    });
  });

  it("runs statement-body page evaluate sources", async () => {
    const page = {
      evaluate: vi.fn(async (evaluateFn: (args: unknown) => unknown, args: unknown) =>
        evaluateFn(args),
      ),
      url: vi.fn(() => "http://127.0.0.1:9222/json/version"),
    };
    setPwToolsCoreCurrentPage(page);

    const result = await mod.evaluateViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      fn: "const value = 41; return value + 1;",
    });

    expect(result).toBe(42);
    expect(page.evaluate.mock.calls[0]?.[1]).toMatchObject({
      fnSource: "async () => {\nconst value = 41; return value + 1;\n}",
    });
  });

  it("runs statement-body ref evaluate sources", async () => {
    const page = {
      url: vi.fn(() => "http://127.0.0.1:9222/json/version"),
    };
    const locator = {
      evaluate: vi.fn(async (evaluateFn: (el: Element, args: unknown) => unknown, args: unknown) =>
        evaluateFn({ textContent: "Ada" } as Element, args),
      ),
    };
    setPwToolsCoreCurrentPage(page);
    setPwToolsCoreCurrentRefLocator(locator);

    const result = await mod.evaluateViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      ref: "1",
      fn: "const text = el.textContent; return text;",
    });

    expect(result).toBe("Ada");
    expect(locator.evaluate.mock.calls[0]?.[1]).toMatchObject({
      fnSource: "async (el) => {\nconst text = el.textContent; return text;\n}",
    });
  });

  it("checks a navigated document before restarting a guarded function wait", async () => {
    let currentUrl = "https://example.com/start";
    const firstDocument = {
      dispose: vi.fn(async () => {}),
    };
    const page = {
      evaluateHandle: vi.fn().mockResolvedValueOnce(firstDocument),
      waitForFunction: vi.fn(async () => {
        currentUrl = "http://169.254.169.254/latest/meta-data/";
        throw new Error("JSHandles can be evaluated only in the context they were created!");
      }),
      url: vi.fn(() => currentUrl),
    };
    getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockImplementation(
      async (...args: unknown[]) => {
        const { page: guardedPage } = args[0] as { page: { url: () => string } };
        if (guardedPage.url().includes("169.254.169.254")) {
          throw new Error("blocked wait navigation");
        }
      },
    );
    setPwToolsCoreCurrentPage(page);

    await expect(
      mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        fn: "() => false",
        ssrfPolicy: { allowPrivateNetwork: false },
      }),
    ).rejects.toThrow("blocked wait navigation");

    expect(page.waitForFunction).toHaveBeenCalledOnce();
    expect(page.evaluateHandle).toHaveBeenCalledOnce();
    getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockImplementation(
      async () => {},
    );
  });

  it("keeps guarded wait predicate truthiness inside the page document", async () => {
    vi.stubGlobal("document", { querySelector: vi.fn(() => ({ nodeType: 1 })) });
    vi.stubGlobal("requestAnimationFrame", () => {
      throw new Error("page patched requestAnimationFrame");
    });
    const documentHandle = {
      evaluate: vi.fn(),
      dispose: vi.fn(async () => {}),
    };
    const waitForFunction = vi.fn(
      async (
        pageFunction: (args: { bound: { document: unknown }; fnSource: string }) => unknown,
        args: { fnSource: string },
        _options: { timeout?: number },
      ) => {
        const result = pageFunction({
          bound: { document: globalThis.document },
          fnSource: args.fnSource,
        });
        return {
          jsonValue: vi.fn(async () => result),
          dispose: vi.fn(async () => {}),
        };
      },
    );
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => documentHandle),
      waitForFunction,
      url: vi.fn(() => "https://example.com/start"),
    });

    try {
      await mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        fn: "function () { return this === undefined && document.querySelector('[data-ready]'); }",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(waitForFunction).toHaveBeenCalledOnce();
    expect(Number.isFinite(waitForFunction.mock.calls[0]?.[2]?.timeout)).toBe(true);
  });

  it("keeps one async predicate invocation in flight while Playwright polls", async () => {
    let resolveFirst!: (value: boolean) => void;
    const firstResult = new Promise<boolean>((resolve) => {
      resolveFirst = resolve;
    });
    const state = { calls: 0, firstResult };
    vi.stubGlobal("document", {});
    vi.stubGlobal("openclawWaitState", state);
    const bound = { document: globalThis.document };
    const documentHandle = { evaluate: vi.fn(), dispose: vi.fn(async () => {}) };
    const waitForFunction = vi.fn(
      async (
        pageFunction: (args: { bound: { document: unknown }; fnSource: string }) => unknown,
        args: { fnSource: string },
      ) => {
        const invoke = () =>
          pageFunction({
            bound,
            fnSource: args.fnSource,
          });
        expect(invoke()).toBe(false);
        expect(invoke()).toBe(false);
        expect(state.calls).toBe(1);
        resolveFirst(false);
        await Promise.resolve();
        await Promise.resolve();
        expect(invoke()).toBe(false);
        await Promise.resolve();
        await Promise.resolve();
        const result = invoke();
        return {
          jsonValue: vi.fn(async () => result),
          dispose: vi.fn(async () => {}),
        };
      },
    );
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => documentHandle),
      waitForFunction,
      url: vi.fn(() => "https://example.com/"),
    });

    try {
      await mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        fn: "async () => { globalThis.openclawWaitState.calls += 1; if (globalThis.openclawWaitState.calls === 1) return await globalThis.openclawWaitState.firstResult; return true; }",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      expect(state.calls).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rechecks policy after navigation destroys document-handle capture", async () => {
    const listeners = new Set<(frame: object) => void>();
    const mainFrame = {};
    const documentHandle = { dispose: vi.fn(async () => {}) };
    const resultHandle = {
      jsonValue: vi.fn(async () => ({ kind: "ready" })),
      dispose: vi.fn(async () => {}),
    };
    const page = {
      mainFrame: vi.fn(() => mainFrame),
      on: vi.fn((event: string, listener: (frame: object) => void) => {
        if (event === "framenavigated") {
          listeners.add(listener);
        }
      }),
      off: vi.fn((event: string, listener: (frame: object) => void) => {
        if (event === "framenavigated") {
          listeners.delete(listener);
        }
      }),
      evaluateHandle: vi
        .fn()
        .mockImplementationOnce(async () => {
          for (const listener of listeners) {
            listener(mainFrame);
          }
          throw new Error("Execution context was destroyed during navigation");
        })
        .mockResolvedValueOnce(documentHandle),
      waitForFunction: vi.fn(async () => resultHandle),
      url: vi.fn(() => "https://example.com/allowed"),
    };
    setPwToolsCoreCurrentPage(page);

    await mod.waitForViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      fn: "() => true",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(page.evaluateHandle).toHaveBeenCalledTimes(2);
    expect(page.waitForFunction).toHaveBeenCalledOnce();
    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledTimes(
      3,
    );
    expect(
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mock.invocationCallOrder[1],
    ).toBeLessThan(page.evaluateHandle.mock.invocationCallOrder[1]!);
  });

  it("rechecks a same-url replacement document before restarting the predicate", async () => {
    const firstDocument = {
      evaluate: vi.fn(async () => {
        throw new Error("document context replaced");
      }),
      dispose: vi.fn(async () => {}),
    };
    const replacementDocument = {
      evaluate: vi.fn(),
      dispose: vi.fn(async () => {}),
    };
    const resultHandle = {
      jsonValue: vi.fn(async () => ({ kind: "ready" })),
      dispose: vi.fn(async () => {}),
    };
    const page = {
      evaluateHandle: vi
        .fn()
        .mockResolvedValueOnce(firstDocument)
        .mockResolvedValueOnce(replacementDocument),
      waitForFunction: vi
        .fn()
        .mockRejectedValueOnce(
          new Error("JSHandles can be evaluated only in the context they were created!"),
        )
        .mockResolvedValueOnce(resultHandle),
      url: vi.fn(() => "https://example.com/same"),
    };
    setPwToolsCoreCurrentPage(page);

    await mod.waitForViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      fn: "() => true",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledTimes(
      4,
    );
    expect(page.waitForFunction).toHaveBeenCalledTimes(2);
    expect(
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mock.invocationCallOrder[3],
    ).toBeLessThan(page.waitForFunction.mock.invocationCallOrder[1]!);
  });

  it("preserves predicate errors that resemble Playwright navigation errors", async () => {
    vi.stubGlobal("document", {});
    const waitForFunction = vi.fn(
      async (
        pageFunction: (args: { bound: { document: unknown }; fnSource: string }) => unknown,
        args: { fnSource: string },
      ) => {
        const result = pageFunction({
          bound: { document: globalThis.document },
          fnSource: args.fnSource,
        });
        return {
          jsonValue: vi.fn(async () => result),
          dispose: vi.fn(async () => {}),
        };
      },
    );
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => ({ dispose: vi.fn(async () => {}) })),
      waitForFunction,
      url: vi.fn(() => "https://example.com"),
    });

    try {
      await expect(
        mod.waitForViaPlaywright({
          cdpUrl: "http://127.0.0.1:18792",
          fn: "() => { throw new Error('JSHandles can be evaluated only in the context they were created!'); }",
          ssrfPolicy: { allowPrivateNetwork: false },
        }),
      ).rejects.toThrow("JSHandles can be evaluated only in the context they were created!");
    } finally {
      vi.unstubAllGlobals();
    }

    expect(waitForFunction).toHaveBeenCalledOnce();
  });

  it("does not retry unrelated failures containing the Playwright navigation message", async () => {
    const waitForFunction = vi.fn(async () => {
      throw new Error(
        "protocol failure after JSHandles can be evaluated only in the context they were created!",
      );
    });
    const evaluateHandle = vi.fn(async () => ({ dispose: vi.fn(async () => {}) }));
    setPwToolsCoreCurrentPage({
      evaluateHandle,
      waitForFunction,
      url: vi.fn(() => "https://example.com"),
    });

    await expect(
      mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        fn: "() => true",
        ssrfPolicy: { allowPrivateNetwork: false },
      }),
    ).rejects.toThrow("protocol failure after JSHandles");

    expect(waitForFunction).toHaveBeenCalledOnce();
    expect(evaluateHandle).toHaveBeenCalledOnce();
  });

  it("does not disconnect Playwright for an ordinary predicate timeout", async () => {
    const documentHandle = {
      evaluate: vi.fn(async () => true),
      dispose: vi.fn(async () => {}),
    };
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => documentHandle),
      waitForFunction: vi.fn(async () => {
        throw new Error("Timed out waiting for condition");
      }),
      url: vi.fn(() => "https://example.com/"),
    });

    await expect(
      mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        fn: "() => false",
        timeoutMs: 250,
        ssrfPolicy: { allowPrivateNetwork: false },
      }),
    ).rejects.toThrow("Timed out waiting for condition");

    expect(getPwToolsCoreSessionMocks().forceDisconnectPlaywrightForTarget).not.toHaveBeenCalled();
  });

  it("disconnects a predicate evaluation that outlives its watchdog", async () => {
    vi.useFakeTimers();
    let rejectLate!: (error: Error) => void;
    const waitForFunction = vi.fn(
      async () =>
        await new Promise<never>((_resolve, reject) => {
          rejectLate = reject;
        }),
    );
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => ({ dispose: vi.fn(async () => {}) })),
      waitForFunction,
      url: vi.fn(() => "https://example.com/"),
    });

    try {
      const pending = mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        fn: "() => false",
        timeoutMs: 250,
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      void pending.catch(() => {});
      await vi.waitFor(() => expect(waitForFunction).toHaveBeenCalledOnce());
      await vi.advanceTimersByTimeAsync(751);
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(pending).rejects.toThrow("Timed out waiting for condition");
      expect(getPwToolsCoreSessionMocks().forceDisconnectPlaywrightForTarget).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "wait predicate timed out" }),
      );
      rejectLate(new Error("late evaluation rejection"));
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it("disconnects an active guarded predicate on abort", async () => {
    const ctrl = new AbortController();
    const waitForFunction = vi.fn(async () => await new Promise<never>(() => {}));
    setPwToolsCoreCurrentPage({
      evaluateHandle: vi.fn(async () => ({ dispose: vi.fn(async () => {}) })),
      waitForFunction,
      url: vi.fn(() => "https://example.com/"),
    });
    const pending = mod.waitForViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      fn: "() => false",
      ssrfPolicy: { allowPrivateNetwork: false },
      signal: ctrl.signal,
    });
    await vi.waitFor(() => expect(waitForFunction).toHaveBeenCalledOnce());

    ctrl.abort(new Error("wait cancelled"));

    await expect(pending).rejects.toThrow("wait cancelled");
    expect(getPwToolsCoreSessionMocks().forceDisconnectPlaywrightForTarget).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "wait predicate aborted" }),
    );
  });

  it("does not disconnect Playwright when a non-function wait is aborted", async () => {
    const ctrl = new AbortController();
    setPwToolsCoreCurrentPage({
      waitForTimeout: vi.fn(() => new Promise<never>(() => {})),
    });
    const pending = mod.waitForViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      timeMs: 10_000,
      signal: ctrl.signal,
    });
    ctrl.abort(new Error("wait cancelled"));

    await expect(pending).rejects.toThrow("wait cancelled");
    expect(getPwToolsCoreSessionMocks().forceDisconnectPlaywrightForTarget).not.toHaveBeenCalled();
  });

  it("does not start or disconnect a guarded predicate after pre-abort", async () => {
    const ctrl = new AbortController();
    ctrl.abort(new Error("wait cancelled"));
    const evaluateHandle = vi.fn();
    setPwToolsCoreCurrentPage({
      evaluateHandle,
      url: vi.fn(() => "https://example.com/"),
    });

    await expect(
      mod.waitForViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        fn: "() => true",
        ssrfPolicy: { allowPrivateNetwork: false },
        signal: ctrl.signal,
      }),
    ).rejects.toThrow("wait cancelled");
    expect(evaluateHandle).not.toHaveBeenCalled();
    expect(getPwToolsCoreSessionMocks().forceDisconnectPlaywrightForTarget).not.toHaveBeenCalled();
  });

  it("runs the post-keypress navigation guard when navigation starts shortly after the keypress resolves", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const page = {
        keyboard: {
          press: vi.fn(async () => {
            setTimeout(() => {
              currentUrl = "http://127.0.0.1:9222/private-target";
              for (const listener of listeners) {
                listener();
              }
            }, 10);
          }),
        },
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentPage(page);

      const task = mod.pressKeyViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        key: "Enter",
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(10);
      await task;

      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults non-finite keypress delays before calling Playwright", async () => {
    vi.useFakeTimers();
    try {
      const press = vi.fn(async () => {});
      const page = {
        keyboard: { press },
        on: vi.fn(),
        off: vi.fn(),
        url: vi.fn(() => "http://127.0.0.1:9222/json/version"),
      };
      setPwToolsCoreCurrentPage(page);

      const task = mod.pressKeyViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        key: "Enter",
        delayMs: Number.NaN,
        ssrfPolicy: { allowPrivateNetwork: false },
      });

      await vi.advanceTimersByTimeAsync(250);
      await task;

      expect(press).toHaveBeenCalledWith("Enter", { delay: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates blocked delayed submit navigation instead of reporting type success", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "https://example.com/form";
      const locator = {
        fill: vi.fn(async () => {}),
        press: vi.fn(async () => {
          setTimeout(() => {
            currentUrl = "http://127.0.0.1:9222/private-target";
            for (const listener of listeners) {
              listener();
            }
          }, 10);
        }),
      };
      const page = {
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentRefLocator(locator);
      setPwToolsCoreCurrentPage(page);

      const blocked = new Error("blocked delayed interaction navigation");
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mockRejectedValueOnce(
        blocked,
      );

      const task = mod.typeViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        ref: "1",
        text: "hello",
        submit: true,
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const rejection = expect(task).rejects.toThrow("blocked delayed interaction navigation");

      await vi.advanceTimersByTimeAsync(10);
      await rejection;
      expect(listeners.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not run the post-click navigation guard when the url is unchanged", async () => {
    const click = vi.fn(async () => {});
    const page = { url: vi.fn(() => "http://127.0.0.1:9222/json/version") };
    setPwToolsCoreCurrentRefLocator({ click });
    setPwToolsCoreCurrentPage(page);

    await mod.clickViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      ref: "1",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).not.toHaveBeenCalled();
  });

  it("does not run the navigation guard when only the URL hash changes (same-document navigation)", async () => {
    const click = vi.fn(async () => {});
    const page = {
      url: vi
        .fn()
        .mockReturnValueOnce("https://example.com/page")
        .mockReturnValue("https://example.com/page#section"),
    };
    setPwToolsCoreCurrentRefLocator({ click });
    setPwToolsCoreCurrentPage(page);

    await mod.clickViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      ref: "1",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).not.toHaveBeenCalled();
  });

  it("runs the navigation guard when a same-URL reload fires framenavigated during a click", async () => {
    // A page reload (form submit, location.reload()) keeps the URL identical but
    // fires framenavigated. Prior to the isHashOnlyNavigation fix, didCrossDocumentUrlChange
    // would treat currentUrl === previousUrl as "no navigation" and skip the SSRF guard.
    const listeners = new Set<() => void>();
    const sameUrl = "http://192.168.1.1/admin";
    const click = vi.fn(async () => {
      // Simulate reload: URL stays the same but framenavigated fires during the click
      for (const listener of listeners) {
        listener();
      }
    });
    const page = {
      on: vi.fn((event: string, listener: () => void) => {
        if (event === "framenavigated") {
          listeners.add(listener);
        }
      }),
      off: vi.fn((event: string, listener: () => void) => {
        if (event === "framenavigated") {
          listeners.delete(listener);
        }
      }),
      url: vi.fn(() => sameUrl),
    };
    setPwToolsCoreCurrentRefLocator({ click });
    setPwToolsCoreCurrentPage(page);

    await mod.clickViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      ref: "1",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      response: null,
      ssrfPolicy: { allowPrivateNetwork: false },
      targetId: "T1",
    });
  });

  it("checks the current page before evaluate and skips the post-evaluate guard when the url is unchanged", async () => {
    const page = {
      evaluate: vi.fn(async () => "ok"),
      url: vi.fn(() => "http://127.0.0.1:9222/json/version"),
    };
    setPwToolsCoreCurrentPage(page);

    const result = await mod.evaluateViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      fn: "() => 1",
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(result).toBe("ok");
    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledTimes(
      1,
    );
    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      response: null,
      ssrfPolicy: { allowPrivateNetwork: false },
      targetId: "T1",
    });
    expect(
      getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely.mock.invocationCallOrder[0],
    ).toBeLessThan(page.evaluate.mock.invocationCallOrder[0]);
  });

  it("propagates the SSRF policy through batch interaction actions", async () => {
    const click = vi.fn(async () => {});
    const page = {
      url: vi.fn().mockReturnValueOnce("about:blank").mockReturnValue("https://example.com/after"),
    };
    setPwToolsCoreCurrentRefLocator({ click });
    setPwToolsCoreCurrentPage(page);

    await mod.batchViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      ssrfPolicy: { allowPrivateNetwork: false },
      actions: [{ kind: "click", ref: "1" }],
    });

    expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      response: null,
      ssrfPolicy: { allowPrivateNetwork: false },
      targetId: "T1",
    });
  });

  it("runs the post-evaluate navigation guard when evaluate rejects after triggering navigation", async () => {
    vi.useFakeTimers();
    try {
      const listeners = new Set<() => void>();
      let currentUrl = "http://127.0.0.1:9222/json/version";
      const page = {
        evaluate: vi.fn(async () => {
          setTimeout(() => {
            currentUrl = "http://127.0.0.1:9222/json/list";
            for (const listener of listeners) {
              listener();
            }
          }, 0);
          throw new Error("evaluate failed after scheduling navigation");
        }),
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.add(listener);
          }
        }),
        off: vi.fn((event: string, listener: () => void) => {
          if (event === "framenavigated") {
            listeners.delete(listener);
          }
        }),
        url: vi.fn(() => currentUrl),
      };
      setPwToolsCoreCurrentPage(page);

      const blocked = new Error("blocked interaction navigation");
      getPwToolsCoreSessionMocks()
        .assertPageNavigationCompletedSafely.mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(blocked);

      const task = mod.evaluateViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        fn: "() => location.href = 'http://127.0.0.1:9222/json/list'",
        ssrfPolicy: { allowPrivateNetwork: false },
      });
      const expectation = expect(task).rejects.toThrow("blocked interaction navigation");

      await vi.runAllTimersAsync();
      await expectation;

      expect(getPwToolsCoreSessionMocks().assertPageNavigationCompletedSafely).toHaveBeenCalledWith(
        {
          cdpUrl: "http://127.0.0.1:18792",
          page,
          response: null,
          ssrfPolicy: { allowPrivateNetwork: false },
          targetId: "T1",
        },
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns click downloads without adding a second policy grace", async () => {
    const page = { url: vi.fn(() => "https://example.com") };
    const click = vi.fn(async () => {});
    const drain = vi.fn(async () => [
      {
        url: "https://example.com/report.pdf",
        suggestedFilename: "report.pdf",
        path: "/tmp/openclaw/downloads/report.pdf",
      },
    ]);
    const dispose = vi.fn();
    getPwToolsCoreSessionMocks().beginActionDownloadCaptureOnPage.mockReturnValueOnce({
      drain,
      dispose,
    });
    setPwToolsCoreCurrentPage(page);
    setPwToolsCoreCurrentRefLocator({ click });

    const result = await mod.executeActViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      action: { kind: "click", ref: "1" },
      ssrfPolicy: { allowPrivateNetwork: false },
    });

    expect(result.downloads).toEqual([
      {
        url: "https://example.com/report.pdf",
        suggestedFilename: "report.pdf",
        path: "/tmp/openclaw/downloads/report.pdf",
      },
    ]);
    expect(drain).toHaveBeenCalledWith({
      firstEventGraceMs: 0,
      maxWaitMs: 1_000,
      quietMs: 250,
    });
    expect(dispose).toHaveBeenCalledOnce();
    expect(getPwToolsCoreSessionMocks().beginActionDownloadCaptureOnPage).toHaveBeenCalledWith(
      page,
      { beforeSave: expect.any(Function) },
    );
  });

  it("quarantines the target without closing it when an action download fails policy", async () => {
    const page = { url: vi.fn(() => "https://example.com") };
    const click = vi.fn(async () => {});
    const blocked = new Error("blocked action download");
    blocked.name = "InvalidBrowserNavigationUrlError";
    const dispose = vi.fn();
    getPwToolsCoreSessionMocks().beginActionDownloadCaptureOnPage.mockReturnValueOnce({
      drain: vi.fn(async () => {
        throw blocked;
      }),
      dispose,
    });
    setPwToolsCoreCurrentPage(page);
    setPwToolsCoreCurrentRefLocator({ click });

    await expect(
      mod.executeActViaPlaywright({
        cdpUrl: "http://127.0.0.1:18792",
        targetId: "T1",
        action: { kind: "click", ref: "1" },
      }),
    ).rejects.toBe(blocked);

    expect(getPwToolsCoreSessionMocks().quarantineBlockedNavigationTarget).toHaveBeenCalledWith({
      cdpUrl: "http://127.0.0.1:18792",
      page,
      targetId: "T1",
    });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("captures key-triggered downloads with a bounded event grace", async () => {
    const page = {
      keyboard: { press: vi.fn(async () => {}) },
      url: vi.fn(() => "https://example.com"),
    };
    const drain = vi.fn(async () => [
      {
        url: "https://example.com/report.pdf",
        suggestedFilename: "report.pdf",
        path: "/tmp/openclaw/downloads/report.pdf",
      },
    ]);
    const dispose = vi.fn();
    getPwToolsCoreSessionMocks().beginActionDownloadCaptureOnPage.mockReturnValueOnce({
      drain,
      dispose,
    });
    setPwToolsCoreCurrentPage(page);

    const result = await mod.executeActViaPlaywright({
      cdpUrl: "http://127.0.0.1:18792",
      targetId: "T1",
      action: { kind: "press", key: "Enter" },
    });

    expect(result.downloads).toEqual([
      expect.objectContaining({ suggestedFilename: "report.pdf" }),
    ]);
    expect(drain).toHaveBeenCalledWith({
      firstEventGraceMs: 250,
      maxWaitMs: 1_000,
      quietMs: 250,
    });
    expect(dispose).toHaveBeenCalledOnce();
  });
});
