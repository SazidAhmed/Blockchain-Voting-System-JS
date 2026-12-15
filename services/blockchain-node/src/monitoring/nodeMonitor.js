/**
 * Node Monitor Module
 * Monitors node health, blockchain synchronization, and network statistics
 */

const EventEmitter = require("events");

class NodeMonitor extends EventEmitter {
  constructor(nodeId, nodeType = "validator") {
    super();
    this.nodeId = nodeId;
    this.nodeType = nodeType;
    this.startTime = Date.now();
    this.stats = {
      blocksProduced: 0,
      votesProcessed: 0,
      lastBlockTime: null,
      chainHeight: 0,
    };
    this.blockTimes = [];
    this.maxBlockTimes = 100;
  }

  /**
   * Update chain height
   */
  updateChainHeight(height) {
    this.stats.chainHeight = height;
    this.emit("chain_height_updated", { nodeId: this.nodeId, height });
  }

  /**
   * Record block production
   */
  recordBlockProduced(block) {
    this.stats.blocksProduced++;
    const now = Date.now();
    this.stats.lastBlockTime = now;

    // Track block production times
    if (this.blockTimes.length >= this.maxBlockTimes) {
      this.blockTimes.shift();
    }
    this.blockTimes.push({
      timestamp: now,
      index: block.index,
      transactionCount:
        block.data && block.data.transactions
          ? block.data.transactions.length
          : 0,
    });

    this.emit("block_produced", {
      nodeId: this.nodeId,
      blockIndex: block.index,
      transactionCount:
        block.data && block.data.transactions
          ? block.data.transactions.length
          : 0,
    });
  }

  /**
   * Record vote processed
   */
  recordVoteProcessed() {
    this.stats.votesProcessed++;
    this.emit("vote_processed", { nodeId: this.nodeId });
  }

  /**
   * Get node status
   */
  getNodeStatus() {
    const uptime = Date.now() - this.startTime;

    return {
      nodeId: this.nodeId,
      nodeType: this.nodeType,
      status: "healthy",
      chainHeight: this.stats.chainHeight,
      blocksProduced: this.stats.blocksProduced,
      votesProcessed: this.stats.votesProcessed,
      lastBlockTime: this.stats.lastBlockTime,
      uptime: uptime,
      uptimeFormatted: this.formatUptime(uptime),
      averageBlockTime: this.averageBlockInterval(),
      timestamp: Date.now(),
    };
  }

  /**
   * Average time between consecutive blocks in ms (0 with fewer than two).
   * The mean of the gaps is the span divided by the number of gaps.
   */
  averageBlockInterval(samples = this.blockTimes) {
    if (samples.length < 2) return 0;
    const span = samples[samples.length - 1].timestamp - samples[0].timestamp;
    return Math.round(span / (samples.length - 1));
  }

  /**
   * Get network status (requires peerManager)
   */
  getNetworkStatus(peerManager, blockchain) {
    const peerStats = peerManager.getStats();
    const chainHeight = blockchain ? blockchain.chain.length : 0;

    return {
      nodeId: this.nodeId,
      totalNodes: peerStats.totalPeers + 1, // Including this node
      healthyNodes: peerStats.healthyPeers + 1,
      unhealthyNodes: peerStats.unhealthyPeers,
      consensusStatus: this.determineConsensusStatus(peerStats.healthyPeers),
      chainHeight: chainHeight,
      blocksProduced: this.stats.blocksProduced,
      votesProcessed: this.stats.votesProcessed,
      averageBlockTime: this.averageBlockInterval(this.blockTimes.slice(-10)),
      peers: peerStats.peers,
      timestamp: Date.now(),
    };
  }

  /**
   * Determine consensus status
   */
  determineConsensusStatus(healthyPeers) {
    // Majority of total nodes (this + peers) required for consensus
    const totalNodes = process.env.TOTAL_NODES || 5;
    const consensusThreshold = Math.floor(totalNodes / 2) + 1;
    const healthyWithSelf = healthyPeers + 1;

    if (healthyWithSelf >= consensusThreshold) {
      return "active";
    } else if (healthyWithSelf >= 1) {
      return "degraded";
    } else {
      return "offline";
    }
  }

  /**
   * Format uptime
   */
  formatUptime(milliseconds) {
    const seconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ${hours % 24}h`;
    if (hours > 0) return `${hours}h ${minutes % 60}m`;
    if (minutes > 0) return `${minutes}m ${seconds % 60}s`;
    return `${seconds}s`;
  }

  /**
   * Get block production metrics
   */
  getBlockProductionMetrics() {
    if (this.blockTimes.length === 0) {
      return {
        totalBlocksProduced: 0,
        blockTimes: [],
        averageBlockTime: 0,
        lastBlockTime: this.stats.lastBlockTime,
      };
    }

    const blockTimes = [];
    for (let i = 1; i < this.blockTimes.length; i++) {
      blockTimes.push(
        this.blockTimes[i].timestamp - this.blockTimes[i - 1].timestamp,
      );
    }

    return {
      totalBlocksProduced: this.stats.blocksProduced,
      blockIntervals: blockTimes.slice(-10), // Last 10 intervals
      averageBlockTime: this.averageBlockInterval(),
      minBlockTime: blockTimes.length > 0 ? Math.min(...blockTimes) : 0,
      maxBlockTime: blockTimes.length > 0 ? Math.max(...blockTimes) : 0,
      lastBlockTime: this.stats.lastBlockTime,
    };
  }
}

module.exports = NodeMonitor;
