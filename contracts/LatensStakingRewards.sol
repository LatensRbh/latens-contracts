// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
}

/**
 * @title LatensStakingRewards
 * @notice Continuous per-second $LTNS staking contract on Robinhood Chain (Chain ID 4663).
 *         Flexible staking with zero lockup, zero withdrawal penalties, strict single-token
 *         principal isolation (totalStaked is never co-mingled with reward reserves and cannot
 *         be withdrawn by any admin), and multi-epoch funding by owner or rewardsDistributor.
 */
contract LatensStakingRewards {
    struct EpochInfo {
        uint256 epochId;
        uint256 rewardAmount;
        uint256 rolloverAmount;
        uint256 rewardRate;
        uint64 durationSeconds;
        uint64 startedAt;
        uint64 periodFinish;
        address funder;
    }

    uint256 private constant PRECISION = 1e18;
    uint64 public constant MIN_EPOCH_DURATION = 1 days;
    uint64 public constant MAX_EPOCH_DURATION = 90 days;

    address public immutable stakingToken;
    address public immutable rewardsToken;

    address public owner;
    address public rewardsDistributor;

    uint256 private _unlocked = 1;

    uint256 public totalStaked;
    uint256 public rewardRate;
    uint256 public periodFinish;
    uint256 public lastUpdateTime;
    uint256 public rewardPerTokenStored;

    uint256 public currentEpoch;
    uint256 public totalRewardsFunded;
    uint256 public totalRewardsDistributed;
    uint256 public totalRewardsClaimed;
    uint256 public rewardReserveBalance;
    uint256 public undistributedRewardReserve;

    mapping(address => uint256) private _stakedBalances;
    mapping(address => uint256) public userRewardPerTokenPaid;
    mapping(address => uint256) public rewards;
    mapping(uint256 => EpochInfo) public epochs;

    event Staked(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event RewardPaid(address indexed user, uint256 reward);
    event EpochFunded(
        uint256 indexed epochId,
        address indexed funder,
        uint256 rewardAmount,
        uint256 rolloverAmount,
        uint256 rewardRate,
        uint64 durationSeconds,
        uint64 startedAt,
        uint64 periodFinish
    );
    event RewardsDistributorUpdated(
        address indexed previousDistributor,
        address indexed newDistributor
    );
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error Unauthorized();
    error ReentrancyBlocked();
    error InvalidAddress();
    error InvalidAmount();
    error InvalidDuration();
    error InsufficientStakeBalance();
    error InsufficientRewardReserve();
    error RewardRateTooLow();
    error NoUnaccountedRewards();
    error PrincipalIsolationViolation();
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

    modifier onlyRewardManager() {
        if (msg.sender != owner && msg.sender != rewardsDistributor) {
            revert Unauthorized();
        }
        _;
    }

    constructor(
        address tokenAddress,
        address initialOwner,
        address initialRewardsDistributor
    ) {
        if (
            tokenAddress == address(0) ||
            initialOwner == address(0) ||
            initialRewardsDistributor == address(0)
        ) {
            revert InvalidAddress();
        }

        stakingToken = tokenAddress;
        rewardsToken = tokenAddress;
        owner = initialOwner;
        rewardsDistributor = initialRewardsDistributor;

        emit OwnershipTransferred(address(0), initialOwner);
        emit RewardsDistributorUpdated(address(0), initialRewardsDistributor);
    }

    /**
     * @notice Standard ERC-20 compatible balance getter returning staked $LTNS for tier verification.
     */
    function balanceOf(address account) external view returns (uint256) {
        return _stakedBalances[account];
    }

    function stakedBalanceOf(address account) external view returns (uint256) {
        return _stakedBalances[account];
    }

    function totalSupply() external view returns (uint256) {
        return totalStaked;
    }

    function effectivePeriodFinish() public view returns (uint256) {
        if (totalStaked == 0 && lastUpdateTime < periodFinish && block.timestamp > lastUpdateTime) {
            return block.timestamp + (periodFinish - lastUpdateTime);
        }
        return periodFinish;
    }

    function lastTimeRewardApplicable() public view returns (uint256) {
        uint256 finish = effectivePeriodFinish();
        return block.timestamp < finish ? block.timestamp : finish;
    }

    function rewardPerToken() public view returns (uint256) {
        if (totalStaked == 0) {
            return rewardPerTokenStored;
        }
        uint256 applicableTime = lastTimeRewardApplicable();
        if (applicableTime <= lastUpdateTime) {
            return rewardPerTokenStored;
        }
        uint256 elapsed = applicableTime - lastUpdateTime;
        return rewardPerTokenStored + ((elapsed * rewardRate * PRECISION) / totalStaked);
    }

    function earned(address account) public view returns (uint256) {
        return
            ((_stakedBalances[account] * (rewardPerToken() - userRewardPerTokenPaid[account])) /
                PRECISION) +
            rewards[account];
    }

    function getPoolSummary()
        external
        view
        returns (
            uint256 _totalStaked,
            uint256 _rewardRate,
            uint256 _periodFinish,
            uint256 _lastUpdateTime,
            uint256 _currentEpoch,
            uint256 _totalRewardsDistributed,
            uint256 _rewardReserveBalance
        )
    {
        uint256 effFinish = effectivePeriodFinish();
        uint256 effLastUpdate = (totalStaked == 0 &&
            lastUpdateTime < periodFinish &&
            block.timestamp > lastUpdateTime)
            ? block.timestamp
            : lastUpdateTime;

        uint256 liveDistributed = totalRewardsDistributed;
        if (totalStaked > 0) {
            uint256 applicable = block.timestamp < effFinish ? block.timestamp : effFinish;
            if (applicable > lastUpdateTime) {
                uint256 pending = (applicable - lastUpdateTime) * rewardRate;
                if (pending > undistributedRewardReserve) {
                    pending = undistributedRewardReserve;
                }
                liveDistributed += pending;
            }
        }

        return (
            totalStaked,
            rewardRate,
            effFinish,
            effLastUpdate,
            currentEpoch,
            liveDistributed,
            rewardReserveBalance
        );
    }

    function getUserPosition(
        address account
    )
        external
        view
        returns (
            uint256 stakedBalance,
            uint256 earnedRewards,
            uint256 walletTokenBalance,
            uint256 walletAllowance
        )
    {
        if (account == address(0)) {
            return (0, 0, 0, 0);
        }
        return (
            _stakedBalances[account],
            earned(account),
            IERC20Minimal(stakingToken).balanceOf(account),
            IERC20Minimal(stakingToken).allowance(account, address(this))
        );
    }

    function getEpochHistory(
        uint256 fromEpoch,
        uint256 toEpoch
    ) external view returns (EpochInfo[] memory items) {
        if (currentEpoch == 0 || fromEpoch == 0 || fromEpoch > toEpoch || fromEpoch > currentEpoch) {
            return new EpochInfo[](0);
        }
        uint256 cappedEnd = toEpoch > currentEpoch ? currentEpoch : toEpoch;
        uint256 count = cappedEnd - fromEpoch + 1;
        items = new EpochInfo[](count);
        for (uint256 i = 0; i < count; i += 1) {
            items[i] = epochs[fromEpoch + i];
        }
    }

    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        _updateReward(msg.sender);

        uint256 balBefore = IERC20Minimal(stakingToken).balanceOf(address(this));
        _safeTransferFrom(stakingToken, msg.sender, address(this), amount);
        uint256 received = IERC20Minimal(stakingToken).balanceOf(address(this)) - balBefore;
        if (received == 0) revert InvalidAmount();

        totalStaked += received;
        _stakedBalances[msg.sender] += received;

        emit Staked(msg.sender, received);
    }

    function withdraw(uint256 amount) public nonReentrant {
        _withdraw(msg.sender, amount);
    }

    function getReward() public nonReentrant returns (uint256 reward) {
        reward = _getReward(msg.sender);
    }

    function exit() external nonReentrant {
        uint256 staked = _stakedBalances[msg.sender];
        if (staked > 0) {
            _withdraw(msg.sender, staked);
        }
        _getReward(msg.sender);
    }

    function fundEpoch(
        uint256 rewardAmount,
        uint256 durationSeconds
    ) external nonReentrant onlyRewardManager {
        if (rewardAmount == 0) revert InvalidAmount();
        if (durationSeconds < MIN_EPOCH_DURATION || durationSeconds > MAX_EPOCH_DURATION) {
            revert InvalidDuration();
        }

        _updateReward(address(0));

        uint256 balBefore = IERC20Minimal(stakingToken).balanceOf(address(this));
        _safeTransferFrom(stakingToken, msg.sender, address(this), rewardAmount);
        uint256 received = IERC20Minimal(stakingToken).balanceOf(address(this)) - balBefore;
        if (received == 0) revert InvalidAmount();

        rewardReserveBalance += received;
        undistributedRewardReserve += received;
        totalRewardsFunded += received;

        _activateEpoch(received, durationSeconds, msg.sender);
    }

    function notifyDirectTransferEpoch(
        uint256 durationSeconds
    ) external nonReentrant onlyRewardManager {
        if (durationSeconds < MIN_EPOCH_DURATION || durationSeconds > MAX_EPOCH_DURATION) {
            revert InvalidDuration();
        }

        _updateReward(address(0));

        uint256 currentBalance = IERC20Minimal(stakingToken).balanceOf(address(this));
        uint256 accountedBalance = totalStaked + rewardReserveBalance;
        if (currentBalance <= accountedBalance) {
            revert NoUnaccountedRewards();
        }

        uint256 unaccounted = currentBalance - accountedBalance;
        rewardReserveBalance += unaccounted;
        undistributedRewardReserve += unaccounted;
        totalRewardsFunded += unaccounted;

        _activateEpoch(unaccounted, durationSeconds, msg.sender);
    }

    function setRewardsDistributor(address newDistributor) external onlyOwner {
        if (newDistributor == address(0)) revert InvalidAddress();
        address prev = rewardsDistributor;
        rewardsDistributor = newDistributor;
        emit RewardsDistributorUpdated(prev, newDistributor);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        address prev = owner;
        owner = newOwner;
        emit OwnershipTransferred(prev, newOwner);
    }

    function _activateEpoch(
        uint256 newlyAddedReward,
        uint256 durationSeconds,
        address funder
    ) internal {
        uint256 leftover = 0;
        if (block.timestamp < periodFinish) {
            uint256 remainingSeconds = periodFinish - block.timestamp;
            leftover = remainingSeconds * rewardRate;
        }

        uint256 totalForEpoch = newlyAddedReward + leftover;
        uint256 newRewardRate = totalForEpoch / durationSeconds;
        if (newRewardRate == 0) revert RewardRateTooLow();

        uint256 requiredReserve = newRewardRate * durationSeconds;
        if (requiredReserve > undistributedRewardReserve) {
            revert InsufficientRewardReserve();
        }

        uint256 contractBalance = IERC20Minimal(stakingToken).balanceOf(address(this));
        if (contractBalance < totalStaked + rewardReserveBalance) {
            revert PrincipalIsolationViolation();
        }

        rewardRate = newRewardRate;
        uint64 startedAt = uint64(block.timestamp);
        uint64 finishAt = uint64(block.timestamp + durationSeconds);
        lastUpdateTime = startedAt;
        periodFinish = finishAt;

        unchecked {
            currentEpoch += 1;
        }

        epochs[currentEpoch] = EpochInfo({
            epochId: currentEpoch,
            rewardAmount: newlyAddedReward,
            rolloverAmount: leftover,
            rewardRate: newRewardRate,
            durationSeconds: uint64(durationSeconds),
            startedAt: startedAt,
            periodFinish: finishAt,
            funder: funder
        });

        emit EpochFunded(
            currentEpoch,
            funder,
            newlyAddedReward,
            leftover,
            newRewardRate,
            uint64(durationSeconds),
            startedAt,
            finishAt
        );
    }

    function _withdraw(address account, uint256 amount) internal {
        if (amount == 0) revert InvalidAmount();
        uint256 userStaked = _stakedBalances[account];
        if (amount > userStaked) revert InsufficientStakeBalance();

        _updateReward(account);

        _stakedBalances[account] = userStaked - amount;
        totalStaked -= amount;

        _safeTransfer(stakingToken, account, amount);
        emit Withdrawn(account, amount);
    }

    function _getReward(address account) internal returns (uint256 reward) {
        _updateReward(account);
        reward = rewards[account];
        if (reward > 0) {
            if (reward > rewardReserveBalance) revert InsufficientRewardReserve();
            rewards[account] = 0;
            rewardReserveBalance -= reward;
            totalRewardsClaimed += reward;

            _safeTransfer(stakingToken, account, reward);

            if (IERC20Minimal(stakingToken).balanceOf(address(this)) < totalStaked) {
                revert PrincipalIsolationViolation();
            }

            emit RewardPaid(account, reward);
        }
    }

    function _updateReward(address account) internal {
        if (totalStaked == 0) {
            if (lastUpdateTime < periodFinish && block.timestamp > lastUpdateTime) {
                uint256 unspentDuration = periodFinish - lastUpdateTime;
                lastUpdateTime = block.timestamp;
                periodFinish = block.timestamp + unspentDuration;
            } else {
                lastUpdateTime = lastTimeRewardApplicable();
            }
        } else {
            uint256 applicableTime = lastTimeRewardApplicable();
            if (applicableTime > lastUpdateTime) {
                uint256 elapsed = applicableTime - lastUpdateTime;
                uint256 distributed = elapsed * rewardRate;
                if (distributed > undistributedRewardReserve) {
                    distributed = undistributedRewardReserve;
                }
                undistributedRewardReserve -= distributed;
                totalRewardsDistributed += distributed;
                rewardPerTokenStored += (elapsed * rewardRate * PRECISION) / totalStaked;
                lastUpdateTime = applicableTime;
            }
        }

        if (account != address(0)) {
            rewards[account] = earned(account);
            userRewardPerTokenPaid[account] = rewardPerTokenStored;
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
