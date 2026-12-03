import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Common, Hardfork, Mainnet } from "@ethereumjs/common";
import { createEVM } from "@ethereumjs/evm";
import { createAddressFromString, hexToBytes } from "@ethereumjs/util";
import solc from "solc";
import {
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  parseEther,
} from "viem";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const artifactPath = path.resolve(__dirname, "..", "artifacts", "LatensStakingRewards.json");
const stdJsonPath = path.resolve(
  __dirname,
  "..",
  "artifacts",
  "staking-standard-json-input.json"
);

const MOCK_ERC20_SOL = `
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;
contract MockLTNS {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }
    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "BAL");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "BAL");
        require(allowance[from][msg.sender] >= amount, "ALW");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}
`;

function compileMockToken() {
  const input = {
    language: "Solidity",
    sources: { "MockLTNS.sol": { content: MOCK_ERC20_SOL } },
    settings: {
      evmVersion: "paris",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const c = out.contracts["MockLTNS.sol"].MockLTNS;
  return { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}` };
}

const OWNER = "0x304Ba12941910E932ed92D650A66391f527d2d29";
const VAULT = "0x463621971e2b6d2f9E9409Db0822D7000edDfdbd";
const ALICE = "0x1111111111111111111111111111111111111111";
const BOB = "0x2222222222222222222222222222222222222222";
const ATTACKER = "0x9999999999999999999999999999999999999999";

async function setupHarness() {
  const stakingArtifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const mockToken = compileMockToken();

  const common = new Common({ chain: Mainnet, hardfork: Hardfork.Merge });
  const evm = await createEVM({ common });

  let currentTimestamp = 1_700_000_000n;

  function makeBlock() {
    return {
      header: {
        timestamp: currentTimestamp,
        number: 1n,
        coinbase: createAddressFromString(OWNER),
        gasLimit: 30_000_000n,
        difficulty: 0n,
        prevRandao: new Uint8Array(32),
        baseFeePerGas: 0n,
      },
    };
  }

  async function deploy(from, bytecodeHex, encodedArgsHex = "0x") {
    const fullHex = `${bytecodeHex}${encodedArgsHex.slice(2)}`;
    const res = await evm.runCall({
      caller: createAddressFromString(from),
      data: hexToBytes(fullHex),
      gasLimit: 15_000_000n,
      block: makeBlock(),
    });
    assert.equal(res.execResult.exceptionError, undefined, "Contract deploy failed");
    return res.createdAddress.toString();
  }

  async function callContract(from, to, abi, functionName, args = []) {
    const data = encodeFunctionData({ abi, functionName, args });
    const res = await evm.runCall({
      caller: createAddressFromString(from),
      to: createAddressFromString(to),
      data: hexToBytes(data),
      gasLimit: 10_000_000n,
      block: makeBlock(),
    });
    if (res.execResult.exceptionError) {
      const err = new Error(`Reverted: ${res.execResult.exceptionError.error}`);
      err.reverted = true;
      throw err;
    }
    const returnHex = `0x${Buffer.from(res.execResult.returnValue).toString("hex")}`;
    if (returnHex === "0x") return undefined;
    return decodeFunctionResult({ abi, functionName, data: returnHex });
  }

  const tokenAddr = await deploy(OWNER, mockToken.bytecode);
  const ctorArgs = encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "address" }],
    [tokenAddr, OWNER, VAULT]
  );
  const stakingAddr = await deploy(OWNER, stakingArtifact.bytecode, ctorArgs);

  return {
    evm,
    tokenAddr,
    stakingAddr,
    tokenAbi: mockToken.abi,
    stakingAbi: stakingArtifact.abi,
    advanceTime: (sec) => {
      currentTimestamp += BigInt(sec);
    },
    getTimestamp: () => currentTimestamp,
    callToken: (from, fn, args = []) =>
      callContract(from, tokenAddr, mockToken.abi, fn, args),
    callStaking: (from, fn, args = []) =>
      callContract(from, stakingAddr, stakingArtifact.abi, fn, args),
  };
}

test("LatensStakingRewards compiles cleanly with zero admin drain functions", () => {
  assert.ok(fs.existsSync(artifactPath));
  assert.ok(fs.existsSync(stdJsonPath));
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  assert.equal(artifact.contractName, "LatensStakingRewards");
  assert.equal(artifact.evmVersion, "paris");

  const fnNames = artifact.abi
    .filter((i) => i.type === "function")
    .map((i) => i.name);

  for (const fn of [
    "stake",
    "withdraw",
    "getReward",
    "exit",
    "fundEpoch",
    "notifyDirectTransferEpoch",
    "getPoolSummary",
    "getUserPosition",
    "getEpochHistory",
    "balanceOf",
  ]) {
    assert.ok(fnNames.includes(fn), `Missing ${fn}`);
  }

  for (const forbidden of [
    "recoverERC20",
    "sweep",
    "emergencyWithdrawAdmin",
    "drain",
    "withdrawTokens",
  ]) {
    assert.ok(!fnNames.includes(forbidden), `Forbidden admin function ${forbidden} found`);
  }
});

test("Zero-staker window freezes rewardPerTokenStored and preserves 100% of Epoch 01 rewards", async () => {
  const h = await setupHarness();
  const epochReward = parseEther("3293955.710299687699662654");
  const fiveDays = 5n * 86_400n; // 432,000s

  await h.callToken(OWNER, "mint", [VAULT, epochReward]);
  await h.callToken(VAULT, "approve", [h.stakingAddr, epochReward]);
  await h.callStaking(VAULT, "fundEpoch", [epochReward, fiveDays]);

  // 7,200 seconds (2 hours) pass with zero stakers
  h.advanceTime(7_200n);
  assert.equal(await h.callStaking(ALICE, "rewardPerToken"), 0n);

  // Alice stakes 1,000,000 $LTNS
  const aliceStake = parseEther("1000000");
  await h.callToken(OWNER, "mint", [ALICE, aliceStake]);
  await h.callToken(ALICE, "approve", [h.stakingAddr, aliceStake]);
  await h.callStaking(ALICE, "stake", [aliceStake]);

  // Advance full 5 days after Alice entered
  h.advanceTime(fiveDays);

  const earned = await h.callStaking(ALICE, "earned", [ALICE]);
  const expectedStreamed = (epochReward / fiveDays) * fiveDays;
  const diff = expectedStreamed > earned ? expectedStreamed - earned : earned - expectedStreamed;
  assert.ok(
    diff < parseEther("0.000001"),
    `Expected ~100% of epoch rewards (${expectedStreamed}), got ${earned}`
  );

  // Alice exits: receives full principal + full earned rewards
  await h.callStaking(ALICE, "exit");
  assert.equal(await h.callStaking(ALICE, "totalStaked"), 0n);
  const aliceWalletAfter = await h.callToken(ALICE, "balanceOf", [ALICE]);
  assert.equal(aliceWalletAfter, aliceStake + earned);
});

test("Multi-staker proportional yield (75% / 25%) and strict single-token principal isolation", async () => {
  const h = await setupHarness();
  const duration = 100_000n; // > 1 day (86,400s)
  const rewardPool = parseEther("100000"); // 1 $LTNS / sec

  await h.callToken(OWNER, "mint", [VAULT, rewardPool]);
  await h.callToken(VAULT, "approve", [h.stakingAddr, rewardPool]);
  await h.callStaking(VAULT, "fundEpoch", [rewardPool, duration]);

  const alicePrincipal = parseEther("300000");
  const bobPrincipal = parseEther("100000");

  await h.callToken(OWNER, "mint", [ALICE, alicePrincipal]);
  await h.callToken(OWNER, "mint", [BOB, bobPrincipal]);
  await h.callToken(ALICE, "approve", [h.stakingAddr, alicePrincipal]);
  await h.callToken(BOB, "approve", [h.stakingAddr, bobPrincipal]);

  await h.callStaking(ALICE, "stake", [alicePrincipal]);
  await h.callStaking(BOB, "stake", [bobPrincipal]);

  h.advanceTime(duration);

  const aliceEarned = await h.callStaking(ALICE, "earned", [ALICE]);
  const bobEarned = await h.callStaking(BOB, "earned", [BOB]);

  assert.equal(aliceEarned, parseEther("75000"));
  assert.equal(bobEarned, parseEther("25000"));

  // Claim rewards first: contract must still hold 100% of Alice + Bob principal
  await h.callStaking(ALICE, "getReward");
  await h.callStaking(BOB, "getReward");

  const contractRemaining = await h.callToken(ALICE, "balanceOf", [h.stakingAddr]);
  assert.equal(contractRemaining, alicePrincipal + bobPrincipal);
  assert.equal(await h.callStaking(ALICE, "totalStaked"), alicePrincipal + bobPrincipal);

  // Both withdraw 100% of principal with zero fee
  await h.callStaking(ALICE, "withdraw", [alicePrincipal]);
  await h.callStaking(BOB, "withdraw", [bobPrincipal]);
  assert.equal(await h.callStaking(ALICE, "totalStaked"), 0n);
  assert.equal(await h.callToken(ALICE, "balanceOf", [ALICE]), alicePrincipal + aliceEarned);
  assert.equal(await h.callToken(BOB, "balanceOf", [BOB]), bobPrincipal + bobEarned);
});

test("Mid-epoch fundEpoch rollover and notifyDirectTransferEpoch protect unclaimed user rewards", async () => {
  const h = await setupHarness();
  const duration = 100_000n;
  const epoch1Reward = parseEther("100000"); // 1 $LTNS/s

  await h.callToken(OWNER, "mint", [VAULT, parseEther("500000")]);
  await h.callToken(VAULT, "approve", [h.stakingAddr, parseEther("500000")]);

  const alicePrincipal = parseEther("50000");
  await h.callToken(OWNER, "mint", [ALICE, alicePrincipal]);
  await h.callToken(ALICE, "approve", [h.stakingAddr, alicePrincipal]);
  await h.callStaking(ALICE, "stake", [alicePrincipal]);

  await h.callStaking(VAULT, "fundEpoch", [epoch1Reward, duration]);

  // Halfway through Epoch 1 (50,000s): Alice has accrued 50,000 $LTNS unclaimed, 50,000 $LTNS is leftover
  h.advanceTime(50_000n);
  assert.equal(await h.callStaking(ALICE, "earned", [ALICE]), parseEther("50000"));

  // Top up Epoch 2 with 150,000 $LTNS over 100,000s -> rate should become (150,000 + 50,000) / 100,000 = 2 $LTNS/s
  await h.callStaking(VAULT, "fundEpoch", [parseEther("150000"), duration]);
  const summaryAfterRollover = await h.callStaking(ALICE, "getPoolSummary");
  assert.equal(summaryAfterRollover[1], parseEther("2")); // rewardRate == 2e18
  assert.equal(summaryAfterRollover[4], 2n); // currentEpoch == 2

  // Finish Epoch 2 without Alice claiming yet -> Alice now owed 50,000 + 200,000 = 250,000 $LTNS
  h.advanceTime(duration);
  assert.equal(await h.callStaking(ALICE, "earned", [ALICE]), parseEther("250000"));

  // Direct transfer of 100,000 $LTNS to contract + notifyDirectTransferEpoch:
  // Must NOT touch Alice's 250,000 unclaimed rewards or her 50,000 staked principal!
  await h.callToken(VAULT, "transfer", [h.stakingAddr, parseEther("100000")]);
  await h.callStaking(OWNER, "notifyDirectTransferEpoch", [duration]);

  const summaryEpoch3 = await h.callStaking(ALICE, "getPoolSummary");
  assert.equal(summaryEpoch3[1], parseEther("1")); // rewardRate == 100,000 / 100,000 == 1e18
  assert.equal(summaryEpoch3[4], 3n);

  h.advanceTime(duration);
  await h.callStaking(ALICE, "exit");
  assert.equal(
    await h.callToken(ALICE, "balanceOf", [ALICE]),
    alicePrincipal + parseEther("350000")
  );
});

test("Unauthorized calls and invalid parameters revert strictly", async () => {
  const h = await setupHarness();
  const validDuration = 86_400n;
  await h.callToken(OWNER, "mint", [ATTACKER, parseEther("10000")]);
  await h.callToken(ATTACKER, "approve", [h.stakingAddr, parseEther("10000")]);

  await assert.rejects(() =>
    h.callStaking(ATTACKER, "fundEpoch", [parseEther("1000"), validDuration])
  );
  await assert.rejects(() =>
    h.callStaking(ATTACKER, "notifyDirectTransferEpoch", [validDuration])
  );
  await assert.rejects(() =>
    h.callStaking(ATTACKER, "setRewardsDistributor", [ATTACKER])
  );
  await assert.rejects(() =>
    h.callStaking(VAULT, "setRewardsDistributor", [ATTACKER])
  );
  await assert.rejects(() =>
    h.callStaking(ATTACKER, "transferOwnership", [ATTACKER])
  );
  // Duration shorter than 1 day or longer than 90 days must revert
  await h.callToken(OWNER, "mint", [VAULT, parseEther("10000")]);
  await h.callToken(VAULT, "approve", [h.stakingAddr, parseEther("10000")]);
  await assert.rejects(() =>
    h.callStaking(VAULT, "fundEpoch", [parseEther("1000"), 3600n])
  );
  await assert.rejects(() =>
    h.callStaking(VAULT, "fundEpoch", [parseEther("1000"), 91n * 86_400n])
  );
  // Zero stake / over-withdraw must revert
  await assert.rejects(() => h.callStaking(ATTACKER, "stake", [0n]));
  await assert.rejects(() => h.callStaking(ATTACKER, "withdraw", [1n]));
});
