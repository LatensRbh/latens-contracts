// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

/**
 * @title LatensComputeEscrow
 * @notice Programmable GPU compute lease escrow and milestone settlement on Robinhood Chain (4663).
 *         Supports native ETH (address(0)), USDG, and $LTNS with permissionless timeout refunds
 *         if upstream instance provisioning does not complete within PROVISION_TIMEOUT.
 */
contract LatensComputeEscrow {
    enum LeaseStatus {
        None,
        Locked,
        Active,
        Settled,
        Refunded
    }

    struct Lease {
        address buyer;
        address supplier;
        address token;
        uint256 amount;
        uint64 createdAt;
        uint64 activatedAt;
        uint64 expiresAt;
        uint64 durationSeconds;
        uint16 feeBps;
        LeaseStatus status;
    }

    uint64 public constant MIN_DURATION = 600;
    uint64 public constant MAX_DURATION = 30 days;
    uint64 public constant PROVISION_TIMEOUT = 30 minutes;
    uint16 public constant MAX_FEE_BPS = 1000;

    address public owner;
    address public operator;
    address public treasury;

    uint256 private _unlocked = 1;

    mapping(address => bool) public allowedTokens;
    mapping(bytes32 => Lease) public leases;

    uint256 public totalLeasesLocked;
    uint256 public totalLeasesSettled;
    uint256 public totalLeasesRefunded;
    uint256 public totalNativeLocked;

    event LeaseLocked(
        bytes32 indexed leaseId,
        address indexed buyer,
        address indexed token,
        uint256 amount,
        address supplier,
        uint64 durationSeconds,
        uint16 feeBps
    );
    event LeaseActivated(bytes32 indexed leaseId, string providerInstanceRef, uint64 expiresAt);
    event LeaseSettled(
        bytes32 indexed leaseId,
        address indexed supplier,
        uint256 supplierPayout,
        uint256 protocolFee,
        uint256 buyerRefund
    );
    event LeaseRefunded(bytes32 indexed leaseId, address indexed buyer, uint256 amount, string reason);
    event AllowedTokenUpdated(address indexed token, bool allowed);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error Unauthorized();
    error ReentrancyBlocked();
    error InvalidAddress();
    error InvalidParameters();
    error TokenNotAllowed();
    error LeaseAlreadyExists();
    error LeaseNotFound();
    error InvalidLeaseState();
    error ProvisionTimeoutNotReached();
    error LeaseStillRunning();
    error TransferFailed();

    modifier nonReentrant() {
        if (_unlocked != 1) revert ReentrancyBlocked();
        _unlocked = 2;
        _;
        _unlocked = 1;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    constructor(
        address initialTreasury,
        address initialOperator,
        address ltnsToken,
        address usdgToken
    ) {
        if (initialTreasury == address(0) || initialOperator == address(0)) {
            revert InvalidAddress();
        }
        owner = msg.sender;
        treasury = initialTreasury;
        operator = initialOperator;

        if (ltnsToken != address(0)) {
            allowedTokens[ltnsToken] = true;
            emit AllowedTokenUpdated(ltnsToken, true);
        }
        if (usdgToken != address(0)) {
            allowedTokens[usdgToken] = true;
            emit AllowedTokenUpdated(usdgToken, true);
        }

        uint256 preFunded = address(this).balance;
        if (preFunded > 0) {
            (bool ok, ) = initialTreasury.call{value: preFunded}("");
            if (!ok) revert TransferFailed();
        }
    }

    function lockNativeLease(
        bytes32 leaseId,
        address supplier,
        uint64 durationSeconds,
        uint16 feeBps
    ) external payable nonReentrant {
        if (leaseId == bytes32(0) || msg.value == 0) revert InvalidParameters();
        if (durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) revert InvalidParameters();
        if (feeBps > MAX_FEE_BPS) revert InvalidParameters();
        if (leases[leaseId].status != LeaseStatus.None) revert LeaseAlreadyExists();

        address resolvedSupplier = supplier == address(0) ? treasury : supplier;

        leases[leaseId] = Lease({
            buyer: msg.sender,
            supplier: resolvedSupplier,
            token: address(0),
            amount: msg.value,
            createdAt: uint64(block.timestamp),
            activatedAt: 0,
            expiresAt: 0,
            durationSeconds: durationSeconds,
            feeBps: feeBps,
            status: LeaseStatus.Locked
        });

        unchecked {
            totalLeasesLocked += 1;
            totalNativeLocked += msg.value;
        }

        emit LeaseLocked(
            leaseId,
            msg.sender,
            address(0),
            msg.value,
            resolvedSupplier,
            durationSeconds,
            feeBps
        );
    }

    function lockTokenLease(
        bytes32 leaseId,
        address token,
        uint256 amount,
        address supplier,
        uint64 durationSeconds,
        uint16 feeBps
    ) external nonReentrant {
        if (leaseId == bytes32(0) || amount == 0) revert InvalidParameters();
        if (token == address(0) || !allowedTokens[token]) revert TokenNotAllowed();
        if (durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) revert InvalidParameters();
        if (feeBps > MAX_FEE_BPS) revert InvalidParameters();
        if (leases[leaseId].status != LeaseStatus.None) revert LeaseAlreadyExists();

        address resolvedSupplier = supplier == address(0) ? treasury : supplier;

        uint256 balBefore = IERC20Minimal(token).balanceOf(address(this));
        _safeTransferFrom(token, msg.sender, address(this), amount);
        uint256 received = IERC20Minimal(token).balanceOf(address(this)) - balBefore;
        if (received == 0) revert TransferFailed();

        leases[leaseId] = Lease({
            buyer: msg.sender,
            supplier: resolvedSupplier,
            token: token,
            amount: received,
            createdAt: uint64(block.timestamp),
            activatedAt: 0,
            expiresAt: 0,
            durationSeconds: durationSeconds,
            feeBps: feeBps,
            status: LeaseStatus.Locked
        });

        unchecked {
            totalLeasesLocked += 1;
        }

        emit LeaseLocked(
            leaseId,
            msg.sender,
            token,
            received,
            resolvedSupplier,
            durationSeconds,
            feeBps
        );
    }

    function confirmDelivery(bytes32 leaseId, string calldata providerInstanceRef) external {
        Lease storage lease = leases[leaseId];
        if (lease.status == LeaseStatus.None) revert LeaseNotFound();
        if (msg.sender != operator && msg.sender != owner && msg.sender != lease.buyer) {
            revert Unauthorized();
        }
        if (lease.status != LeaseStatus.Locked) revert InvalidLeaseState();

        uint64 nowTs = uint64(block.timestamp);
        uint64 endTs = nowTs + lease.durationSeconds;
        lease.activatedAt = nowTs;
        lease.expiresAt = endTs;
        lease.status = LeaseStatus.Active;

        emit LeaseActivated(leaseId, providerInstanceRef, endTs);
    }

    function releaseMilestone(bytes32 leaseId) external nonReentrant {
        Lease storage lease = leases[leaseId];
        if (lease.status == LeaseStatus.None) revert LeaseNotFound();

        if (msg.sender == lease.buyer) {
            if (lease.status != LeaseStatus.Locked && lease.status != LeaseStatus.Active) {
                revert InvalidLeaseState();
            }
        } else if (msg.sender == operator || msg.sender == owner) {
            if (lease.status != LeaseStatus.Active) revert InvalidLeaseState();
        } else if (msg.sender == lease.supplier) {
            if (lease.status != LeaseStatus.Active) revert InvalidLeaseState();
            if (block.timestamp < lease.expiresAt) revert LeaseStillRunning();
        } else {
            revert Unauthorized();
        }

        lease.status = LeaseStatus.Settled;
        unchecked {
            totalLeasesSettled += 1;
        }

        _distributePayout(leaseId, lease, lease.amount, 0);
    }

    function settleProRata(bytes32 leaseId, uint64 usedSeconds) external nonReentrant {
        Lease storage lease = leases[leaseId];
        if (lease.status == LeaseStatus.None) revert LeaseNotFound();
        if (msg.sender != operator && msg.sender != owner) revert Unauthorized();
        if (lease.status != LeaseStatus.Active) revert InvalidLeaseState();

        uint64 cappedUsed = usedSeconds > lease.durationSeconds ? lease.durationSeconds : usedSeconds;
        uint256 billableAmount = (lease.amount * uint256(cappedUsed)) / uint256(lease.durationSeconds);
        uint256 buyerRefund = lease.amount - billableAmount;

        lease.status = LeaseStatus.Settled;
        unchecked {
            totalLeasesSettled += 1;
        }

        _distributePayout(leaseId, lease, billableAmount, buyerRefund);
    }

    function refundLease(bytes32 leaseId, string calldata reason) external nonReentrant {
        Lease storage lease = leases[leaseId];
        if (lease.status == LeaseStatus.None) revert LeaseNotFound();
        if (msg.sender != operator && msg.sender != owner) revert Unauthorized();
        if (lease.status != LeaseStatus.Locked && lease.status != LeaseStatus.Active) {
            revert InvalidLeaseState();
        }

        uint256 refundAmount = lease.amount;
        lease.status = LeaseStatus.Refunded;
        unchecked {
            totalLeasesRefunded += 1;
        }

        _payout(lease.token, lease.buyer, refundAmount);
        emit LeaseRefunded(leaseId, lease.buyer, refundAmount, reason);
    }

    function claimExpiredLockRefund(bytes32 leaseId) external nonReentrant {
        Lease storage lease = leases[leaseId];
        if (lease.status == LeaseStatus.None) revert LeaseNotFound();
        if (msg.sender != lease.buyer) revert Unauthorized();
        if (lease.status != LeaseStatus.Locked) revert InvalidLeaseState();
        if (block.timestamp < uint256(lease.createdAt) + uint256(PROVISION_TIMEOUT)) {
            revert ProvisionTimeoutNotReached();
        }

        uint256 refundAmount = lease.amount;
        lease.status = LeaseStatus.Refunded;
        unchecked {
            totalLeasesRefunded += 1;
        }

        _payout(lease.token, lease.buyer, refundAmount);
        emit LeaseRefunded(leaseId, lease.buyer, refundAmount, "PROVISION_TIMEOUT_EXPIRED");
    }

    function setAllowedToken(address token, bool allowed) external onlyOwner {
        if (token == address(0)) revert InvalidAddress();
        allowedTokens[token] = allowed;
        emit AllowedTokenUpdated(token, allowed);
    }

    function setOperator(address newOperator) external onlyOwner {
        if (newOperator == address(0)) revert InvalidAddress();
        address prev = operator;
        operator = newOperator;
        emit OperatorUpdated(prev, newOperator);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert InvalidAddress();
        address prev = treasury;
        treasury = newTreasury;
        emit TreasuryUpdated(prev, newTreasury);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        address prev = owner;
        owner = newOwner;
        emit OwnershipTransferred(prev, newOwner);
    }

    function computeLeaseId(string calldata rentalCode) external pure returns (bytes32) {
        return keccak256(bytes(rentalCode));
    }

    function sweepSurplusNative() external onlyOwner nonReentrant {
        uint256 bal = address(this).balance;
        if (bal <= totalNativeLocked) return;
        uint256 surplus = bal - totalNativeLocked;
        (bool ok, ) = treasury.call{value: surplus}("");
        if (!ok) revert TransferFailed();
    }

    function _distributePayout(
        bytes32 leaseId,
        Lease storage lease,
        uint256 billableAmount,
        uint256 buyerRefund
    ) internal {
        uint256 protocolFee = 0;
        uint256 supplierPayout = billableAmount;

        if (billableAmount > 0) {
            if (lease.supplier == treasury) {
                _payout(lease.token, treasury, billableAmount);
            } else {
                protocolFee = (billableAmount * uint256(lease.feeBps)) / 10_000;
                supplierPayout = billableAmount - protocolFee;
                if (supplierPayout > 0) {
                    _payout(lease.token, lease.supplier, supplierPayout);
                }
                if (protocolFee > 0) {
                    _payout(lease.token, treasury, protocolFee);
                }
            }
        }

        if (buyerRefund > 0) {
            _payout(lease.token, lease.buyer, buyerRefund);
        }

        emit LeaseSettled(leaseId, lease.supplier, supplierPayout, protocolFee, buyerRefund);
    }

    function _payout(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) {
            totalNativeLocked -= amount;
            (bool ok, ) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            _safeTransfer(token, to, amount);
        }
    }

    function _safeTransfer(address token, address to, uint256 value) internal {
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, value)
        );
        if (!ok || (ret.length > 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }

    function _safeTransferFrom(address token, address from, address to, uint256 value) internal {
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transferFrom.selector, from, to, value)
        );
        if (!ok || (ret.length > 0 && !abi.decode(ret, (bool)))) {
            revert TransferFailed();
        }
    }
}
