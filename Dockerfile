FROM python:3.14-slim

WORKDIR /app
COPY pyproject.toml README.md ./
COPY scripts/get_model.py ./scripts/
COPY src ./src
RUN python scripts/get_model.py && pip install --no-cache-dir . && rm -r src scripts

ENTRYPOINT ["section-ranking"]
CMD ["/app/input", "/app/output"]
