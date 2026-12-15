const express = require("express");
const helmet = require("helmet");

const healthRoute = require("./routes/health");
const membersRoute = require("./routes/members");
const lookupRoute = require("./routes/lookup");
const errorHandler = require("./middleware/errorHandler");

const app = express();
app.disable("x-powered-by");
app.use(helmet({ hsts: false }));

app.use(express.json());

// Root discovery route — dev only
if (process.env.NODE_ENV !== "production") {
  app.get("/", (_req, res) => {
    res.json({
      service: "Institution API",
      port: process.env.PORT || 4000,
      endpoints: {
        health: "/api/health",
        members: "/api/members",
        lookup: "/api/lookup",
      },
    });
  });
}

app.use(healthRoute);
// No rate limit here: the backend is the only caller (API key required), so a
// per-address limit would count every voter as one client. The backend limits
// each user and network itself.
app.use(membersRoute);
app.use(lookupRoute);

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: "Not Found",
    message: `${req.method} ${req.originalUrl} does not exist`,
    status: 404,
    availableEndpoints: [
      "GET /health",
      "GET /members",
      "GET /lookup",
    ],
  });
});

app.use(errorHandler);

module.exports = app;
