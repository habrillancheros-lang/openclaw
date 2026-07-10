import { describe, expect, it, vi } from "vitest";
import { releaseWorktreeLeaseAndSessionAdmission } from "./worktree-lease.js";

describe("releaseWorktreeLeaseAndSessionAdmission", () => {
  it("releases session admission when worktree lease cleanup fails", async () => {
    const releaseSessionWorkAdmission = vi.fn();
    const releaseWorktreeLease = vi.fn(async () => {
      throw new Error("worktree unlock failed");
    });

    await expect(
      releaseWorktreeLeaseAndSessionAdmission({
        releaseWorktreeLease,
        releaseSessionWorkAdmission,
      }),
    ).rejects.toThrow("worktree unlock failed");

    expect(releaseSessionWorkAdmission).toHaveBeenCalledOnce();
  });
});
