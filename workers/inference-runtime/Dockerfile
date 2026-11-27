FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HF_HUB_DISABLE_TELEMETRY=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN python3 -m pip install --no-cache-dir -r requirements.txt
COPY runtime.py ./

ENV RUNTIME_HOST=0.0.0.0
ENV RUNTIME_PORT=8090
ENV AXYRON_MODEL_REF=AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
ENV AXYRON_MODEL_CACHE=/models
ENV AXYRON_INFERENCE_DEVICE=cuda
ENV MAX_TOKENS_HARD=256

EXPOSE 8090
CMD ["python3", "runtime.py"]
