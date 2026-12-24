const express = require('express');

module.exports = function createMetricsRoutes(metrics) {
    const router = express.Router();

    router.get('/metrics', (req, res) => {
        res.set('Content-Type', 'text/plain; charset=utf-8');
        res.send(metrics.generateMetrics());
    });

    return router;
};
