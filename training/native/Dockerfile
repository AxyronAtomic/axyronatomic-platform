ARG CUDA_BASE_IMAGE=nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04
FROM ${CUDA_BASE_IMAGE}

ARG GIT_SHA=unknown
ARG TORCH_VERSION=2.15.0

LABEL org.opencontainers.image.title="axyron-atomic-native-training"
LABEL org.opencontainers.image.revision="${GIT_SHA}"
LABEL org.opencontainers.image.description="AXYRON ATOMIC native training engine (built image NOT_VERIFIED until executed on provider GPU)"

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/opt/atomic \
    PIP_NO_CACHE_DIR=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip python3-venv git ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/atomic

COPY training/native/requirements-gpu.txt /opt/atomic/requirements-gpu.txt
RUN python3 -m pip install --break-system-packages -r /opt/atomic/requirements-gpu.txt \
    && python3 -c "import torch; assert torch.__version__.startswith('${TORCH_VERSION}')"

COPY training/native/README.md /opt/atomic/README.md
COPY training/native/atomic_native /opt/atomic/atomic_native
COPY training/native/requirements-optional.txt /opt/atomic/requirements-optional.txt
COPY training/native/docker/entrypoint.sh /usr/local/bin/atomic-entrypoint

RUN chmod +x /usr/local/bin/atomic-entrypoint \
    && useradd --create-home --uid 10001 atomic \
    && mkdir -p /workspace/persistent /workspace/output \
    && chown -R atomic:atomic /workspace /opt/atomic

USER atomic
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/atomic-entrypoint"]
CMD ["python3", "-m", "atomic_native.hardware"]
