import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const deployment = JSON.parse(
  fs.readFileSync(path.join(rootDir, "deployments", "robinhood-4663.json"), "utf8")
);
const artifact = JSON.parse(
  fs.readFileSync(path.join(rootDir, "artifacts", "LatensComputeEscrow.json"), "utf8")
);
const stdJsonInput = JSON.parse(
  fs.readFileSync(path.join(rootDir, "artifacts", "standard-json-input.json"), "utf8")
);

const url = `https://sourcify.dev/server/v2/verify/${deployment.chainId}/${deployment.address}`;
const payload = {
  stdJsonInput,
  compilerVersion: artifact.compilerVersion.replace(/^v/, ""),
  contractIdentifier: "contracts/LatensComputeEscrow.sol:LatensComputeEscrow",
  creationTransactionHash: deployment.deploymentTxHash,
};

const res = await fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(payload),
});
const body = await res.json();
console.log("Sourcify HTTP", res.status, JSON.stringify(body, null, 2));

if (body.verificationId) {
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    const poll = await fetch(`https://sourcify.dev/server/v2/verify/${body.verificationId}`);
    const pollJson = await poll.json();
    console.log("Poll:", JSON.stringify(pollJson));
    if (pollJson.isJobCompleted) {
      break;
    }
  }
}
