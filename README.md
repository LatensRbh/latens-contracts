# `@latens/contracts`

Programmable GPU compute escrow and milestone settlement contracts on **Robinhood Chain (Chain ID `4663`)** powering [LATENS](https://latens.trade).

***

## Overview

`LatensComputeEscrow` locks buyer funds on Robinhood Chain when provisioning dedicated bare-metal or PCIe GPU leases (`NVIDIA B200`, `H200`, `H100`, `A100`, `L40S`, `RTX 5090`, `RTX 4090`) across the LATENS execution desk and `HTTP 402 (x402)` autonomous agent gateway.

### Supported Settlement Rails (Chain ID `4663`)

| Asset | Contract / Identifier | Decimals | Fee Schedule |
| :--- | :--- | :--- | :--- |
| **`$LTNS`** | `0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9` | `18` | Tier fee minus **15 bps** token rail rebate |
| **`USDG`** | `0x5fc5360d0400a0fd4f2af552add042d716f1d168` | `6` | Standard tier fee (`25` to `100` bps) |
| **Native `ETH`** | `0x0000000000000000000000000000000000000000` | `18` | Single-transaction payable lock |

***

## Lifecycle & Trust Guarantees

1. **Lease Lock (`lockNativeLease` / `lockTokenLease`):**
   - Buyer locks exact lease quote keyed by deterministic `leaseId = keccak256(bytes(rentalCode))`.
   - Emits `LeaseLocked(leaseId, buyer, token, amount, supplier, durationSeconds, feeBps)`.
2. **Delivery Confirmation (`confirmDelivery`):**
   - Triggered once upstream SSH node or bare-metal cluster passes health checks.
   - Anchors `activatedAt` and `expiresAt = activatedAt + durationSeconds` on-chain (`LeaseActivated`).
3. **Permissionless Timeout Protection (`claimExpiredLockRefund`):**
   - If upstream provisioning fails or does not activate within `PROVISION_TIMEOUT` (`30 minutes`), the **buyer wallet can permissionlessly reclaim 100% of locked funds** directly from the contract without waiting for an operator signature.
   - Operators can also trigger immediate zero-delay refunds (`refundLease`) on upstream stock-outs (`Fund-Protection Guard`).
4. **Milestone & Pro-Rata Settlement (`releaseMilestone` / `settleProRata`):**
   - Buyers can release funds at any point, suppliers can settle permissionlessly once `block.timestamp >= expiresAt`, and early terminations split billable runtime versus unused buyer refund on-chain.

***

## Build & Verify

```bash
npm install
npm run compile
npm test
```

Compiled ABI, bytecode, and Blockscout Standard JSON verification bundles are emitted into `artifacts/`.

***

## Links

- **Live Platform:** [https://latens.trade](https://latens.trade)
- **Deployed Escrow (`4663`):** [`0x7c8bBC0231e61c271C3dE65e61a8A0f3cF6eBff3`](https://robinhoodchain.blockscout.com/address/0x7c8bBC0231e61c271C3dE65e61a8A0f3cF6eBff3) (Sourcify + Blockscout + Etherscan `exact_match`, block `128929367`)
- **Roadmap (Phase 03):** [https://latens.trade/roadmap](https://latens.trade/roadmap)
- **`$LTNS` Token (`4663`):** [`0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9`](https://robinhoodchain.blockscout.com/token/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9)
- **Buy `$LTNS` on Pons:** [https://ponsfamily.com/launchpad/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9](https://ponsfamily.com/launchpad/0x6c29b040f7d139c93d22f8d6e29b1528e3ca4bf9)
