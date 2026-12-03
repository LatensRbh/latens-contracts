# `@latens/contracts`

Programmable GPU compute escrow (`LatensComputeEscrow`) and continuous per-second `$LTNS` staking (`LatensStakingRewards`) contracts on **Robinhood Chain (Chain ID `4663`)** powering [LATENS](https://latens.trade).

***

## Verified Mainnet Deployments (Robinhood Chain `4663`)

| Contract | Address | Block | Source Verification |
| :- | :- | :- | :- |
| **`LatensStakingRewards`** | [`0xEA3e54770d126c114BE3f092a250c12F7585baf9`](https://robinhoodchain.blockscout.com/address/0xEA3e54770d126c114BE3f092a250c12F7585baf9#code) | `128977856` | Sourcify (`#60571555`) + Blockscout + Etherscan `exact_match` |
| **`LatensComputeEscrow`** | [`0x7c8bBC0231e61c271C3dE65e61a8A0f3cF6eBff3`](https://robinhoodchain.blockscout.com/address/0x7c8bBC0231e61c271C3dE65e61a8A0f3cF6eBff3#code) | `128929367` | Sourcify (`#60568870`) + Blockscout + Etherscan `exact_match` |

- **Official `$LTNS` Token (`18` decimals):** [`0x6C29B040F7D139C93D22F8D6e29B1528e3cA4bF9`](https://robinhoodchain.blockscout.com/token/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9)
- **Official LATENS Staking Vault (`rewardsDistributor`):** [`0x463621971e2b6d2f9E9409Db0822D7000edDfdbd`](https://robinhoodchain.blockscout.com/address/0x463621971e2b6d2f9E9409Db0822D7000edDfdbd)
- **Open-Market Buyback #01 (`3,293,955.71 $LTNS`):** [`0x0df536d2...5bb7326`](https://robinhoodchain.blockscout.com/tx/0x0df536d28547d4eb34f7574a70679c7f512e932ff1be450b7332ee00d5bb7326)

***

## 1. `LatensStakingRewards` (`contracts/LatensStakingRewards.sol`)

Audited-pattern Synthetix-style continuous per-second `$LTNS` staking contract (Solidity `0.8.28`, `evmVersion: "paris"`, zero external dependencies, built-in reentrancy guard):

- **Flexible Zero-Lockup Staking:** Users call `stake(amount)`, `withdraw(amount)`, `getReward()`, or `exit()` (1-click full principal withdrawal + reward claim) at any time with zero withdrawal fees or penalties.
- **Strict Single-Token Principal Isolation:** Because both `stakingToken` and `rewardsToken` are `$LTNS`, `totalStaked` is tracked strictly separately from `rewardReserveBalance`. Staker principal is never used to pay rewards, enforced by post-transfer invariants, and there are zero admin drain or sweep functions.
- **Zero-Staker Window Protection:** While `totalStaked == 0`, `rewardPerTokenStored` remains frozen and `periodFinish` slides cleanly so early epoch rewards are never burned into thin air before the first staker enters.
- **Multi-Epoch Vault Funding:** `fundEpoch(rewardAmount, durationSeconds)` and `notifyDirectTransferEpoch(durationSeconds)` are callable by `owner` or `rewardsDistributor` (`0x463621971e2b6d2f9E9409Db0822D7000edDfdbd`) for `1` to `90` day epochs, automatically rolling over undistributed leftover rewards and recording on-chain `EpochInfo` history.
- **100% Platform Tier Preservation:** Exposes standard `balanceOf(account)` alongside `getPoolSummary()` and `getUserPosition(account)` so staked `$LTNS` counts 100% toward LATENS Private Desk fee waivers (`0.00%` at `5M`) and Agent API rate limits (`600 RPM`).

***

## 2. `LatensComputeEscrow` (`contracts/LatensComputeEscrow.sol`)

Programmable GPU compute escrow locking buyer funds on Robinhood Chain when provisioning dedicated bare-metal or PCIe GPU leases across the LATENS execution desk and `HTTP 402 (x402)` autonomous agent gateway:

- **Supported Rails:** `$LTNS` (`15 bps` extra settlement fee rebate), `USDG` (`0x5fc5360d0400a0fd4f2af552add042d716f1d168`), and native `ETH`.
- **Permissionless Timeout Protection:** If upstream provisioning fails to activate within `PROVISION_TIMEOUT` (`30 minutes`), the buyer wallet can permissionlessly reclaim 100% of locked funds via `claimExpiredLockRefund(leaseId)`.
- **Milestone & Pro-Rata Settlement:** Supports `confirmDelivery`, `releaseMilestone`, `settleProRata`, and immediate operator `refundLease`.

***

## Build & Test

```bash
npm install
npm run compile
npm test
```

Compiled ABIs, bytecode, and Standard JSON verification bundles are emitted into `artifacts/`, with live mainnet metadata in `deployments/`.

***

## Links

- **Live Staking Terminal:** [https://latens.trade/stake](https://latens.trade/stake)
- **Live Platform:** [https://latens.trade](https://latens.trade)
- **Buy `$LTNS` on Pons:** [https://ponsfamily.com/launchpad/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9](https://ponsfamily.com/launchpad/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9)
