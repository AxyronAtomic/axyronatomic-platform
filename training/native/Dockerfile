ARG CUDA_BASE_IMAGE=nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04
FROM ${CUDA_BASE_IMAGE}

ARG GIT_SHA=unknown
# Keep aligned with requirements-gpu.txt and verify against target driver/CUDA/NCCL on GPU.ai before use.
ARG TORCH_VERSION=2.11.0+cu128
ARG TORCH_CUDA_VERSION=12.8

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

RUN python3 -m pip install --break-system-packages numpy==2.2.6
COPY training/native/requirements-gpu.txt /opt/atomic/requirements-gpu.txt
RUN python3 -m pip install --break-system-packages -r /opt/atomic/requirements-gpu.txt \
    && python3 -c "import torch; assert torch.__version__.startswith('${TORCH_VERSION}'), torch.__version__; assert torch.version.cuda == '${TORCH_CUDA_VERSION}', torch.version.cuda"

COPY training/native/README.md /opt/atomic/README.md
COPY training/native/atomic_native /opt/atomic/atomic_native
COPY training/native/requirements-optional.txt /opt/atomic/requirements-optional.txt
COPY training/native/docker/entrypoint.sh /usr/local/bin/atomic-entrypoint

RUN chmod +x /usr/local/bin/atomic-entrypoint \
    && useradd --create-home --uid 10001 atomic \
    && mkdir -p /workspace/persistent /workspace/output /run/atomic \
    && chown root:root /workspace \
    && chmod 0755 /workspace \
    && chown atomic:atomic /workspace/persistent /workspace/output \
    && chmod 0555 /run/atomic \
    && chown -R root:root /opt/atomic \
    && chmod -R a-w /opt/atomic

USER atomic
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/atomic-entrypoint"]
CMD ["python3", "-m", "atomic_native.hardware"]
