/** Real-behavior proof for open ingress control-plane tool exposure audit finding. */
import { resolve } from "node:path";

const pkgRoot = resolve(import.meta.dirname, "..");
const { collectExposureMatrixFindings } = await import(
  `${pkgRoot}/src/security/audit-extra.sync.ts`
);

let allPassed = true;
function check(label, val) {
  console.log(`  ${val ? "ok" : "FAIL"}: ${label}`);
  if (!val) {
    allPassed = false;
  }
}

const openGroupCodingCfg = {
  channels: { whatsapp: { groupPolicy: "open" } },
  tools: { elevated: { enabled: false }, profile: "coding" },
};

const openDmGatewayCfg = {
  channels: { telegram: { dmPolicy: "open" } },
  tools: { elevated: { enabled: false }, allow: ["gateway"] },
};

const deniedCfg = {
  channels: { whatsapp: { groupPolicy: "open" } },
  tools: { elevated: { enabled: false }, profile: "coding", deny: ["gateway", "cron"] },
};

console.log("=== openclaw security audit exposure matrix (programmatic) ===");

const cases = [
  { label: "open group + coding profile", cfg: openGroupCodingCfg },
  { label: "open DM + tools.allow gateway", cfg: openDmGatewayCfg },
  { label: "open group + deny gateway/cron", cfg: deniedCfg },
];

for (const { label, cfg } of cases) {
  const findings = collectExposureMatrixFindings(cfg);
  const controlPlane = findings.filter(
    (f) => f.checkId === "security.exposure.open_groups_with_control_plane_tools",
  );
  console.log(`\n-- ${label} --`);
  if (controlPlane.length === 0) {
    console.log("(no control-plane finding)");
  } else {
    for (const finding of controlPlane) {
      console.log(`[${finding.severity}] ${finding.checkId}: ${finding.title}`);
      console.log(finding.detail);
    }
  }
}

const codingFindings = collectExposureMatrixFindings(openGroupCodingCfg);
const codingFinding = codingFindings.find(
  (f) => f.checkId === "security.exposure.open_groups_with_control_plane_tools",
);
check(
  "open group + coding profile emits critical control-plane finding with cron",
  Boolean(codingFinding) &&
    codingFinding.severity === "critical" &&
    codingFinding.detail.includes("controlPlane=[cron]"),
);

const gatewayFindings = collectExposureMatrixFindings(openDmGatewayCfg);
check(
  "open DM + explicit gateway allow emits control-plane finding",
  gatewayFindings.some(
    (f) =>
      f.checkId === "security.exposure.open_groups_with_control_plane_tools" &&
      f.detail.includes("controlPlane=[gateway]"),
  ),
);

const deniedFindings = collectExposureMatrixFindings(deniedCfg);
check(
  "deny gateway/cron suppresses control-plane finding",
  !deniedFindings.some(
    (f) => f.checkId === "security.exposure.open_groups_with_control_plane_tools",
  ),
);

console.log(allPassed ? "\nALL PROOF ASSERTIONS PASSED" : "\nSOME ASSERTIONS FAILED");
process.exit(allPassed ? 0 : 1);
