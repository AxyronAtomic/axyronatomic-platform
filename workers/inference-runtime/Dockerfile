FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN python3 -m pip install --no-cache-dir -r requirements.txt
COPY runtime.py ./

ENV RUNTIME_HOST=127.0.0.1
ENV RUNTIME_PORT=8090
ENV AXYRON_MODEL_REF=AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
ENV AXYRON_MODEL_REVISION=main
ENV AXYRON_MODEL_CACHE=/models
ENV AXYRON_MODEL_CONTEXT_LENGTH=131072
ENV MAX_TOKENS_HARD=2048

EXPOSE 8090
CMD ["python3", "runtime.py"]
