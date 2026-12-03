import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import solc from "solc";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const artifactsDir = path.join(rootDir, "artifacts");

const CONTRACTS = [
  {
    contractName: "LatensComputeEscrow",
    sourceRelPath: "contracts/LatensComputeEscrow.sol",
    artifactFile: "LatensComputeEscrow.json",
    stdJsonFile: "standard-json-input.json",
  },
  {
    contractName: "LatensStakingRewards",
    sourceRelPath: "contracts/LatensStakingRewards.sol",
    artifactFile: "LatensStakingRewards.json",
    stdJsonFile: "staking-standard-json-input.json",
  },
];

fs.mkdirSync(artifactsDir, { recursive: true });

const compilerVersion = `v${solc.version().split("+")[0]}+commit.${solc.version().split("+commit.")[1].split(".")[0]}`;

for (const item of CONTRACTS) {
  const contractPath = path.join(rootDir, item.sourceRelPath);
  const source = fs.readFileSync(contractPath, "utf8");

  const standardJsonInput = {
    language: "Solidity",
    sources: {
      [item.sourceRelPath]: {
        content: source,
      },
    },
    settings: {
      evmVersion: "paris",
      optimizer: {
        enabled: true,
        runs: 200,
      },
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "metadata"],
        },
      },
    },
  };

  const rawOutput = solc.compile(JSON.stringify(standardJsonInput));
  const parsed = JSON.parse(rawOutput);

  const errors = (parsed.errors || []).filter((e) => e.severity === "error");
  if (errors.length > 0) {
    for (const err of errors) {
      console.error(err.formattedMessage || err.message);
    }
    process.exit(1);
  }

  const compiled = parsed.contracts?.[item.sourceRelPath]?.[item.contractName];
  if (!compiled?.evm?.bytecode?.object) {
    throw new Error(`Compiled bytecode missing for ${item.contractName}.`);
  }

  const artifact = {
    contractName: item.contractName,
    sourceName: item.sourceRelPath,
    compilerVersion,
    solcFullVersion: solc.version(),
    evmVersion: "paris",
    optimizer: { enabled: true, runs: 200 },
    abi: compiled.abi,
    bytecode: `0x${compiled.evm.bytecode.object}`,
    deployedBytecode: `0x${compiled.evm.deployedBytecode.object}`,
  };

  fs.writeFileSync(
    path.join(artifactsDir, item.artifactFile),
    JSON.stringify(artifact, null, 2) + "\n"
  );
  fs.writeFileSync(
    path.join(artifactsDir, item.stdJsonFile),
    JSON.stringify(standardJsonInput, null, 2) + "\n"
  );

  console.log(
    `Compiled ${item.contractName} (${compilerVersion}, bytecode ${(compiled.evm.bytecode.object.length / 2).toLocaleString()} bytes)`
  );
}
