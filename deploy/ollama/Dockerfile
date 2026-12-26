# Ollama with the model built into the image, so a cold start does not download it.
# Build arg MODELS: space-separated Ollama model names.
FROM ollama/ollama:latest
ARG MODELS="qwen2.5:0.5b"
ENV OLLAMA_HOST=0.0.0.0:11434 \
    OLLAMA_KEEP_ALIVE=-1 \
    OLLAMA_FLASH_ATTENTION=1 \
    OLLAMA_KV_CACHE_TYPE=q8_0
RUN ollama serve & pid=$!; \
    for i in $(seq 1 30); do ollama list >/dev/null 2>&1 && break; sleep 1; done; \
    for m in $MODELS; do ollama pull "$m" || exit 1; done; \
    kill $pid
EXPOSE 11434
