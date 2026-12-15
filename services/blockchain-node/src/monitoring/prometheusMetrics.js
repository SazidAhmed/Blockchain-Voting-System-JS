/**
 * Prometheus Metrics Module for Blockchain Node
 * Exposes metrics at /metrics endpoint compatible with Prometheus scraping
 */

const EventEmitter = require('events');

class PrometheusMetrics extends EventEmitter {
    constructor(nodeId, nodeType, blockchain) {
        super();
        this.nodeId = nodeId;
        this.nodeType = nodeType;
        // Chain height and pool size are read from here when metrics are generated
        this.blockchain = blockchain;
        
        // Counters
        this.blocksCreated = 0;
        this.blocksReceived = 0;
        this.votesProcessed = 0;
        this.byzantineAttacksDetected = 0;
        
        // Gauges
        this.connectedPeers = 0;
        this.healthyPeers = 0;
        this.unhealthyPeers = 0;
        
        // Histograms
        this.transactionLatency = [];
        
        // Timestamps
        this.startTime = Date.now();
    }
    
    /**
     * Record block creation
     */
    recordBlockCreated(blockData) {
        this.blocksCreated++;
        this.emit('block_created', { nodeId: this.nodeId, block: blockData });
    }
    
    /**
     * Record block received
     */
    recordBlockReceived(blockData) {
        this.blocksReceived++;
        this.emit('block_received', { nodeId: this.nodeId, block: blockData });
    }
    
    /**
     * Record vote processed
     */
    recordVoteProcessed(voteData) {
        this.votesProcessed++;
        this.emit('vote_processed', { nodeId: this.nodeId, vote: voteData });
    }
    
    /**
     * Update peer metrics
     */
    updatePeerMetrics(peers, healthyCount, unhealthyCount) {
        this.connectedPeers = peers.length;
        this.healthyPeers = healthyCount;
        this.unhealthyPeers = unhealthyCount;
        this.emit('peer_metrics_updated', {
            nodeId: this.nodeId,
            totalPeers: peers.length,
            healthyPeers: healthyCount,
            unhealthyPeers: unhealthyCount
        });
    }
    
    /**
     * Get uptime in seconds
     */
    getUptime() {
        return Math.floor((Date.now() - this.startTime) / 1000);
    }
    
    /**
     * Calculate average transaction latency
     */
    getAverageTransactionLatency() {
        if (this.transactionLatency.length === 0) return 0;
        const sum = this.transactionLatency.reduce((a, b) => a + b, 0);
        return Math.round(sum / this.transactionLatency.length);
    }
    
    /**
     * Generate Prometheus format metrics
     */
    generateMetrics() {
        const timestamp = Date.now();
        let metrics = '';
        
        // HELP and TYPE
        metrics += `# HELP blockchain_node_info Node information\n`;
        metrics += `# TYPE blockchain_node_info gauge\n`;
        metrics += `blockchain_node_info{node_id="${this.nodeId}",node_type="${this.nodeType}",version="1.0.0"} 1\n\n`;
        
        // Counters
        metrics += `# HELP blockchain_blocks_created_total Total blocks created\n`;
        metrics += `# TYPE blockchain_blocks_created_total counter\n`;
        metrics += `blockchain_blocks_created_total{node_id="${this.nodeId}"} ${this.blocksCreated}\n\n`;
        
        metrics += `# HELP blockchain_blocks_received_total Total blocks received\n`;
        metrics += `# TYPE blockchain_blocks_received_total counter\n`;
        metrics += `blockchain_blocks_received_total{node_id="${this.nodeId}"} ${this.blocksReceived}\n\n`;
        
        metrics += `# HELP blockchain_transactions_processed_total Total transactions processed\n`;
        metrics += `# TYPE blockchain_transactions_processed_total counter\n`;
        metrics += `blockchain_transactions_processed_total{node_id="${this.nodeId}"} ${this.votesProcessed}\n\n`;
        
        metrics += `# HELP blockchain_votes_processed_total Total votes processed\n`;
        metrics += `# TYPE blockchain_votes_processed_total counter\n`;
        metrics += `blockchain_votes_processed_total{node_id="${this.nodeId}"} ${this.votesProcessed}\n\n`;
        
        metrics += `# HELP blockchain_byzantine_attacks_detected_total Total Byzantine attacks detected\n`;
        metrics += `# TYPE blockchain_byzantine_attacks_detected_total counter\n`;
        metrics += `blockchain_byzantine_attacks_detected_total{node_id="${this.nodeId}"} ${this.byzantineAttacksDetected}\n\n`;
        
        // Gauges
        metrics += `# HELP blockchain_chain_height Current chain height\n`;
        metrics += `# TYPE blockchain_chain_height gauge\n`;
        metrics += `blockchain_chain_height{node_id="${this.nodeId}"} ${this.blockchain.chain.length}\n\n`;
        
        metrics += `# HELP blockchain_transaction_pool_size Current transaction pool size\n`;
        metrics += `# TYPE blockchain_transaction_pool_size gauge\n`;
        metrics += `blockchain_transaction_pool_size{node_id="${this.nodeId}"} ${this.blockchain.pendingTransactions.length}\n\n`;
        
        metrics += `# HELP blockchain_connected_peers Current number of connected peers\n`;
        metrics += `# TYPE blockchain_connected_peers gauge\n`;
        metrics += `blockchain_connected_peers{node_id="${this.nodeId}"} ${this.connectedPeers}\n\n`;
        
        metrics += `# HELP blockchain_healthy_peers Current number of healthy peers\n`;
        metrics += `# TYPE blockchain_healthy_peers gauge\n`;
        metrics += `blockchain_healthy_peers{node_id="${this.nodeId}"} ${this.healthyPeers}\n\n`;
        
        metrics += `# HELP blockchain_unhealthy_peers Current number of unhealthy peers\n`;
        metrics += `# TYPE blockchain_unhealthy_peers gauge\n`;
        metrics += `blockchain_unhealthy_peers{node_id="${this.nodeId}"} ${this.unhealthyPeers}\n\n`;
        
        // Latency metrics
        metrics += `# HELP blockchain_transaction_latency_avg Average transaction latency in ms\n`;
        metrics += `# TYPE blockchain_transaction_latency_avg gauge\n`;
        metrics += `blockchain_transaction_latency_avg{node_id="${this.nodeId}"} ${this.getAverageTransactionLatency()}\n\n`;
        
        // Uptime
        metrics += `# HELP blockchain_uptime_seconds Node uptime in seconds\n`;
        metrics += `# TYPE blockchain_uptime_seconds gauge\n`;
        metrics += `blockchain_uptime_seconds{node_id="${this.nodeId}"} ${this.getUptime()}\n\n`;
        
        // Timestamp
        metrics += `# HELP blockchain_metrics_timestamp_ms Timestamp of metric collection\n`;
        metrics += `# TYPE blockchain_metrics_timestamp_ms gauge\n`;
        metrics += `blockchain_metrics_timestamp_ms{node_id="${this.nodeId}"} ${timestamp}\n`;
        
        return metrics;
    }
    
    /**
     * Get metrics as JSON
     */
    getMetricsJSON() {
        return {
            nodeId: this.nodeId,
            nodeType: this.nodeType,
            uptime: this.getUptime(),
            chain: {
                height: this.blockchain.chain.length,
                blocksCreated: this.blocksCreated,
                blocksReceived: this.blocksReceived,
            },
            transactions: {
                processed: this.votesProcessed,
                poolSize: this.blockchain.pendingTransactions.length,
                avgLatency: this.getAverageTransactionLatency(),
            },
            votes: {
                processed: this.votesProcessed,
            },
            security: {
                byzantineAttacksDetected: this.byzantineAttacksDetected,
            },
            network: {
                connectedPeers: this.connectedPeers,
                healthyPeers: this.healthyPeers,
                unhealthyPeers: this.unhealthyPeers,
            },
            timestamp: Date.now(),
        };
    }
}

module.exports = PrometheusMetrics;
