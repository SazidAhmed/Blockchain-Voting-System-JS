# Monitoring Stack

## Architecture

Five services for metrics, alerts and log aggregation:

| Service    | Port | Role                               |
| ---------- | ---- | ---------------------------------- |
| Prometheus | 9090 | Metrics collection, time-series DB |
| Alertmanager | 9093 | Sends alerts to one webhook      |
| Grafana    | 3030 | Visualization, dashboards          |
| Loki       | 3100 | Log aggregation                    |
| Promtail   | —    | Log shipper (Docker → Loki)        |

## Docker Compose

```bash
docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.monitoring.yml --env-file .env up -d
```

Always start it together with the main (or prod) compose file: it shares that file's `backend-net` and waits for its MySQL.

Stop only the monitoring services (`down` with both files would stop the voting system too):

```bash
docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.monitoring.yml --env-file .env rm -sf prometheus alertmanager grafana cadvisor node-exporter mysql-exporter loki promtail
```

## Prometheus

Config: `infra/monitoring/prometheus/prometheus.yml`

- Scrape interval: 15s
- Retention: 30d
- Alert rules: `infra/alerts/*.yml` (loaded via `rule_files`)
- Scrapes: prometheus itself, node-exporter, cAdvisor, MySQL exporter, blockchain nodes (4)
- Not scraped: the backend (it has no `/metrics` endpoint) and the Docker daemon (its metrics endpoint is off by default). A target that can never answer keeps the `ServiceDown` alert firing.
- The MySQL exporter stays up when MySQL is down, so `MySQLDown` also checks `mysql_up == 0`
- Container metrics and alerts select containers by name (`name=~"voting-.*"`). The compose project label is not used: it is taken from the folder the stack is started from (`docker`), not `voting`.

Blockchain node targets (service names, the same in the dev and prod stacks):

```text
blockchain-node:3001
blockchain-node-{2..4}:300{2..4}
```

Custom app metrics at `/metrics` endpoint on each node (requires `prometheusMetrics.js` integration).

## Grafana

Config: `infra/monitoring/grafana/provisioning/`

- Login: `admin` / `GRAFANA_ADMIN_PASSWORD` from `.env`
- Sign-up disabled
- Pie chart panel plugin pre-installed
- Data source provisioning: `infra/monitoring/grafana/provisioning/datasources/prometheus.yml` — auto-configures Prometheus at `http://prometheus:9090`
- Dashboard provisioning: `infra/monitoring/grafana/provisioning/dashboards/voting-system.yml` — loads JSON dashboards from `infra/monitoring/grafana/dashboards/`
- Loki data source not auto-provisioned — add manually in Grafana Settings → Data Sources → Loki at `http://loki:3100`

## Loki

Config: `infra/monitoring/loki/loki-config.yml`

- Auth disabled
- Chunk encoding: snappy
- Ingest listens on port 3100
- Filesystem storage at `/loki/chunks`
- Retention: disabled by default (configurable via `table_manager.retention_period`)

## Promtail

Config: `infra/monitoring/promtail/promtail-config.yml`

- Discovers containers via Docker socket
- Keeps its read positions in the `voting_promtail_data` volume
- Relabels: `container` (container name), `service` (compose service), `project` (compose project)
- Pushes to Loki at `http://loki:3100/loki/api/v1/push`
- Every container on the Docker host is discovered. Select this system's logs by container name, e.g. `{container=~"/?voting-.*"}`

## Service Logging Label Convention

Add to each service in `docker-compose.yml`:

```yaml
logging:
  driver: "json-file"
  options:
    labels: "service=NAME,project=voting"
    max-size: "10m"
    max-file: "3"
```

Promtail reads these labels and ships to Loki. Query in Grafana with LogQL:

```logql
{service="backend"}
{service="blockchain"}
{service="mysql"}
```

## Access

| Component  | URL                             |
| ---------- | ------------------------------- |
| Prometheus | <http://localhost:9090>         |
| Alertmanager | <http://localhost:9093>       |
| Grafana    | <http://localhost:3030>         |
| Loki       | <http://localhost:3100>         |
| cAdvisor   | <http://localhost:8081>         |
| Node Exp.  | <http://localhost:9100/metrics> |

## Data Persistence

Docker volumes: `voting_prometheus_data`, `voting_alertmanager_data`, `voting_grafana_data`, `voting_loki_data`, `voting_promtail_data`.
