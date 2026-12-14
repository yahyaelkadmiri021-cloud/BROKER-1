# Worker-aware production readiness

- GET /health/live reports API process liveness only and is the Docker healthcheck target.
- GET /health reports API and worker heartbeat readiness.
- Set BROKER_REQUIRE_WORKER_HEALTH=true to return HTTP 503 while no fresh worker heartbeat exists.
- API and worker must share the same persistent BROKER_DB_PATH volume.
- A fresh heartbeat proves process liveness, not successful model calls or completed tasks.
- Keep worker restart supervision enabled and monitor queue age and task failures separately.
