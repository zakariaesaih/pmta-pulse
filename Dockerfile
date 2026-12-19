FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --upgrade pip && pip install -r /app/requirements.txt

COPY app /app/app
COPY static /app/static

RUN mkdir -p /app/logs /app/data

EXPOSE 5002

CMD ["gunicorn", "-b", "0.0.0.0:5002", "-k", "gthread", "-w", "2", "--threads", "8", "--timeout", "300", "app.main:app"]
