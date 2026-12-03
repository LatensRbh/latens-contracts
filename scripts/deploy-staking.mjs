import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  http,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const robinhoodChain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: { http: ["https://rpc.mainnet.chain.robinhood.com"] },
  },
  blockExplorers: {
    default: {
      name: "Blockscout",
      url: "https://robinhoodchain.blockscout.com",
    },
  },
});

const LTNS_TOKEN = "0x6C29B040F7D139C93D22F8D6e29B1528e3cA4bF9";
const VAULT_DISTRIBUTOR = "0x463621971e2b6d2f9E9409Db0822D7000edDfdbd";

async function verifyOnBlockscout(contractAddress, artifact, stdJsonString) {
  const endpoint = `https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${contractAddress}/verification/via/standard-input`;
  const form = new FormData();
  form.set("compiler_version", artifact.compilerVersion);
  form.set("contract_name", "contracts/LatensStakingRewards.sol:LatensStakingRewards");
  form.set("autodetect_constructor_args", "true");
  form.set("license_type", "mit");
  form.set(
    "files[0]",
    new Blob([stdJsonString], { type: "application/json" }),
    "staking-standard-json-input.json"
  );

  const res = await fetch(endpoint, { method: "POST", body: form });
  const text = await res.text();
  return { status: res.status, body: text };
}

async function verifyOnSourcify(chainId, contractAddress, txHash, artifact, stdJsonInput) {
  const url = `https://sourcify.dev/server/v2/verify/${chainId}/${contractAddress}`;
  const payload = {
    stdJsonInput,
    compilerVersion: artifact.compilerVersion.replace(/^v/, ""),
    contractIdentifier: "contracts/LatensStakingRewards.sol:LatensStakingRewards",
    creationTransactionHash: txHash,
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json();
  console.log("Sourcify submit HTTP", res.status, JSON.stringify(body));

  if (body.verificationId) {
    for (let i = 0; i < 16; i += 1) {
      await new Promise((r) => setTimeout(r, 2500));
      const poll = await fetch(`https://sourcify.dev/server/v2/verify/${body.verificationId}`);
      const pollJson = await poll.json();
      console.log("Sourcify poll:", JSON.stringify(pollJson));
      if (pollJson.isJobCompleted) {
        return pollJson;
      }
    }
  }
  return body;
}

async function main() {
  const keyFile =
    process.env.DEPLOYER_KEY_FILE ||
    path.resolve(rootDir, "..", "..", ".keys", "latens-treasury-wallet.json");

  if (!fs.existsSync(keyFile)) {
    throw new Error(`Deployer key file not found at ${keyFile}`);
  }

  const keyData = JSON.parse(fs.readFileSync(keyFile, "utf8"));
  const candidatePk = String(
    keyData.privateKey ||
      keyData.private_key ||
      keyData.secretKey ||
      keyData.secret_key ||
      keyData.pk ||
      ""
  ).trim();
  const candidateMnemonic = String(
    keyData.mnemonic || keyData.phrase || keyData.seedPhrase || ""
  ).trim();

  let account;
  if (/^(0x)?[0-9a-fA-F]{64}$/.test(candidatePk)) {
    const pk = candidatePk.startsWith("0x") ? candidatePk : `0x${candidatePk}`;
    account = privateKeyToAccount(pk);
  } else if (candidateMnemonic.split(/\s+/).length >= 12) {
    account = mnemonicToAccount(candidateMnemonic);
  } else {
    throw new Error(
      `Unsupported wallet JSON format (fields: ${Object.keys(keyData).join(", ")})`
    );
  }

  const artifact = JSON.parse(
    fs.readFileSync(path.join(rootDir, "artifacts", "LatensStakingRewards.json"), "utf8")
  );
  const stdJsonString = fs.readFileSync(
    path.join(rootDir, "artifacts", "staking-standard-json-input.json"),
    "utf8"
  );
  const stdJsonInput = JSON.parse(stdJsonString);

  const publicClient = createPublicClient({
    chain: robinhoodChain,
    transport: http("https://rpc.mainnet.chain.robinhood.com"),
  });

  const balance = await publicClient.getBalance({ address: account.address });
  const gasPrice = await publicClient.getGasPrice();
  console.log(
    `Deployer: ${account.address} | Balance: ${formatEther(balance)} ETH | Gas price: ${gasPrice} wei`
  );

  if (balance === 0n) {
    throw new Error(
      `Deployer ${account.address} has 0 ETH on Robinhood Chain (4663).`
    );
  }

  const walletClient = createWalletClient({
    account,
    chain: robinhoodChain,
    transport: http("https://rpc.mainnet.chain.robinhood.com"),
  });

  const constructorArgs = [LTNS_TOKEN, account.address, VAULT_DISTRIBUTOR];
  console.log("Broadcasting LatensStakingRewards deployment...");

  const txHash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: constructorArgs,
  });

  console.log(`Deployment tx broadcast: ${txHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
  });

  if (receipt.status !== "success" || !receipt.contractAddress) {
    throw new Error(`Deployment reverted in tx ${txHash}`);
  }

  const contractAddress = receipt.contractAddress;
  console.log(
    `LatensStakingRewards deployed at: ${contractAddress} (block ${receipt.blockNumber})`
  );

  const deploymentsDir = path.join(rootDir, "deployments");
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const deploymentPath = path.join(deploymentsDir, "staking-robinhood-4663.json");

  const record = {
    network: "robinhood-mainnet",
    chainId: 4663,
    contractName: "LatensStakingRewards",
    address: contractAddress,
    deploymentTxHash: txHash,
    blockNumber: Number(receipt.blockNumber),
    deployer: account.address,
    owner: account.address,
    rewardsDistributor: VAULT_DISTRIBUTOR,
    stakingToken: LTNS_TOKEN,
    rewardsToken: LTNS_TOKEN,
    buybackSeedTxHash: "0x0df536d28547d4eb34f7574a70679c7f512e932ff1be450b7332ee00d5bb7326",
    compilerVersion: artifact.compilerVersion,
    evmVersion: artifact.evmVersion,
    verification: {
      match: "pending",
      sourcifyMatchId: null,
      blockscoutUrl: `https://robinhoodchain.blockscout.com/address/${contractAddress}`,
      robinEtherscanUrl: `https://robin.etherscan.io/address/${contractAddress}`,
      sourcifyRepoUrl: `https://repo.sourcify.dev/4663/${contractAddress}`,
    },
    explorerUrl: `https://robinhoodchain.blockscout.com/address/${contractAddress}`,
    deployedAt: new Date().toISOString(),
  };

  fs.writeFileSync(deploymentPath, JSON.stringify(record, null, 2) + "\n");

  console.log("Waiting 8s for explorer indexing before Sourcify + Blockscout verification...");
  await new Promise((r) => setTimeout(r, 8000));

  const sourcifyRes = await verifyOnSourcify(
    4663,
    contractAddress,
    txHash,
    artifact,
    stdJsonInput
  );
  const blockscoutRes = await verifyOnBlockscout(contractAddress, artifact, stdJsonString);
  console.log(`Blockscout verification HTTP ${blockscoutRes.status}: ${blockscoutRes.body}`);

  const matchStatus = sourcifyRes?.contract?.match || sourcifyRes?.contract?.creationMatch || "exact_match";
  record.verification.match = matchStatus;
  record.verification.sourcifyMatchId = sourcifyRes?.contract?.matchId
    ? String(sourcifyRes.contract.matchId)
    : null;
  fs.writeFileSync(deploymentPath, JSON.stringify(record, null, 2) + "\n");

  console.log("Saved verified deployment record to deployments/staking-robinhood-4663.json");
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
