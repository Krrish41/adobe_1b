FROM --platform=linux/amd64 python:3.9-slim

WORKDIR /app

RUN apt-get update && apt-get install -y build-essential && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY main.py /app/main.py
COPY pdf_parser.py /app/pdf_parser.py
COPY relevance_model.py /app/relevance_model.py
COPY utils.py /app/utils.py

# Copy the manually downloaded model directory into container
COPY model /app/model

ENTRYPOINT ["python", "main.py"]
