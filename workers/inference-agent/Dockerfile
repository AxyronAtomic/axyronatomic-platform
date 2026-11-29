FROM node:22-bookworm-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_HUB_DISABLE_TELEMETRY=1 \
    PORT=8090

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv python3-pip bash ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .
RUN npm install --workspace=@axyron/inference-agent --include-workspace-root=false
RUN npm run typecheck --workspace=@axyron/inference-agent \
 && npm test --workspace=@axyron/inference-agent
RUN python3 -m venv /opt/axyron-gateway-venv \
 && /opt/axyron-gateway-venv/bin/pip install --no-cache-dir -r workers/gpuai-gateway/requirements.txt \
 && python3 -m py_compile workers/gpuai-gateway/main.py

CMD ["bash", "workers/inference-agent/start.sh"]
