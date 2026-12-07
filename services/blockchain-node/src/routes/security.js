const express = require('express');
const { apiKeyAuth } = require('../../middleware/auth');

module.exports = function createSecurityRoutes(securityMonitor) {
    const router = express.Router();

    router.get('/security/status', apiKeyAuth, (req, res) => {
        res.json({
            metrics: securityMonitor.getBehavioralMetrics(),
            quarantined: securityMonitor.getQuarantinedPeers(),
            timestamp: Date.now()
        });
    });

    router.get('/security/report', apiKeyAuth, (req, res) => {
        res.json(securityMonitor.generateSecurityReport());
    });

    return router;
};
