import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, formatEther, http } from "viem";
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

const TREASURY = "0x304Ba12941910E932ed92D650A66391f527d2d29";
const LTNS_TOKEN = "0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9";
const USDG_TOKEN = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

async function verifyOnBlockscout(contractAddress, artifact, stdJsonString) {
  const endpoint = `https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${contractAddress}/verification/via/standard-input`;
  const form = new FormData();
  form.set("compiler_version", artifact.compilerVersion);
  form.set("contract_name", "contracts/LatensComputeEscrow.sol:LatensComputeEscrow");
  form.set("autodetect_constructor_args", "true");
  form.set("license_type", "mit");
  form.set(
    "files[0]",
    new Blob([stdJsonString], { type: "application/json" }),
    "standard-json-input.json"
  );

  const res = await fetch(endpoint, { method: "POST", body: form });
  const text = await res.text();
  return { status: res.status, body: text };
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
    fs.readFileSync(path.join(rootDir, "artifacts", "LatensComputeEscrow.json"), "utf8")
  );
  const stdJsonString = fs.readFileSync(
    path.join(rootDir, "artifacts", "standard-json-input.json"),
    "utf8"
  );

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
      `Deployer ${account.address} has 0 ETH on Robinhood Chain (4663). Fund >= 0.0001 ETH and re-run.`
    );
  }

  const walletClient = createWalletClient({
    account,
    chain: robinhoodChain,
    transport: http("https://rpc.mainnet.chain.robinhood.com"),
  });

  const constructorArgs = [TREASURY, account.address, LTNS_TOKEN, USDG_TOKEN];
  console.log("Broadcasting LatensComputeEscrow deployment...");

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
  console.log(`LatensComputeEscrow deployed at: ${contractAddress} (block ${receipt.blockNumber})`);

  const deploymentsDir = path.join(rootDir, "deployments");
  fs.mkdirSync(deploymentsDir, { recursive: true });
  const record = {
    network: "robinhood-mainnet",
    chainId: 4663,
    contractName: "LatensComputeEscrow",
    address: contractAddress,
    deploymentTxHash: txHash,
    blockNumber: Number(receipt.blockNumber),
    deployer: account.address,
    treasury: TREASURY,
    operator: account.address,
    allowedTokens: {
      LTNS: LTNS_TOKEN,
      USDG: USDG_TOKEN,
      NATIVE_ETH: "0x0000000000000000000000000000000000000000",
    },
    compilerVersion: artifact.compilerVersion,
    evmVersion: artifact.evmVersion,
    explorerUrl: `https://robinhoodchain.blockscout.com/address/${contractAddress}`,
    deployedAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(deploymentsDir, "robinhood-4663.json"),
    JSON.stringify(record, null, 2) + "\n"
  );

  console.log("Waiting 6s for Blockscout indexing before source verification...");
  await new Promise((r) => setTimeout(r, 6000));
  const verifyResult = await verifyOnBlockscout(contractAddress, artifact, stdJsonString);
  console.log(`Blockscout verification HTTP ${verifyResult.status}: ${verifyResult.body}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
