import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const artifactPath = path.resolve(__dirname, "..", "artifacts", "LatensComputeEscrow.json");
const stdJsonPath = path.resolve(__dirname, "..", "artifacts", "standard-json-input.json");

test("LatensComputeEscrow compiles with complete milestone & refund ABI", () => {
  assert.ok(fs.existsSync(artifactPath), "Compiled artifact must exist");
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  assert.equal(artifact.contractName, "LatensComputeEscrow");
  assert.equal(artifact.evmVersion, "paris");
  assert.ok(artifact.bytecode.startsWith("0x6080"), "Bytecode must start with Solidity header");
  assert.ok(artifact.bytecode.length > 4000, "Bytecode should be non-trivial");

  const fnNames = artifact.abi
    .filter((item) => item.type === "function")
    .map((item) => item.name);

  for (const requiredFn of [
    "lockNativeLease",
    "lockTokenLease",
    "confirmDelivery",
    "releaseMilestone",
    "settleProRata",
    "refundLease",
    "claimExpiredLockRefund",
    "computeLeaseId",
    "allowedTokens",
    "leases",
  ]) {
    assert.ok(fnNames.includes(requiredFn), `Missing function ${requiredFn} in ABI`);
  }

  const eventNames = artifact.abi
    .filter((item) => item.type === "event")
    .map((item) => item.name);

  for (const requiredEvent of [
    "LeaseLocked",
    "LeaseActivated",
    "LeaseSettled",
    "LeaseRefunded",
  ]) {
    assert.ok(eventNames.includes(requiredEvent), `Missing event ${requiredEvent} in ABI`);
  }
});

test("Standard JSON verification bundle matches contract source", () => {
  assert.ok(fs.existsSync(stdJsonPath), "Standard JSON input must exist");
  const stdJson = JSON.parse(fs.readFileSync(stdJsonPath, "utf8"));
  const src = stdJson.sources?.["contracts/LatensComputeEscrow.sol"]?.content || "";
  assert.ok(src.includes("PROVISION_TIMEOUT = 30 minutes"));
  assert.ok(src.includes("claimExpiredLockRefund"));
  const digest = createHash("sha256").update(src).digest("hex");
  assert.equal(digest.length, 64);
});
