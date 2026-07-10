export async function releaseWorktreeLeaseAndSessionAdmission(params: {
  releaseWorktreeLease?: () => Promise<void>;
  releaseSessionWorkAdmission: () => void;
}): Promise<void> {
  try {
    await params.releaseWorktreeLease?.();
  } finally {
    params.releaseSessionWorkAdmission();
  }
}
