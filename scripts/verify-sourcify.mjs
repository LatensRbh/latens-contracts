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
const stdJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, "artifacts", "standard-json-input.json"), "utf8")
);

async function main() {
  const url = `https://sourcify.dev/server/v2/verify/${deployment.chainId}/${deployment.address}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stdJsonInput: stdJson,
      compilerVersion: artifact.compilerVersion.replace(/^v/, ""),
      contractIdentifier: "contracts/LatensComputeEscrow.sol:LatensComputeEscrow",
    }),
  });

  const text = await res.text();
  console.log(`Sourcify v2 HTTP ${res.status}: ${text}`);
  if (res.ok) {
    const parsed = JSON.parse(text);
    if (parsed.verificationId) {
      await new Promise((r) => setTimeout(r, 5000));
      const poll = await fetch(
        `https://sourcify.dev/server/v2/verify/${parsed.verificationId}`
      );
      console.log(`Sourcify job status HTTP ${poll.status}: ${await poll.text()}`);
    }
  }
  process.exit(res.ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
