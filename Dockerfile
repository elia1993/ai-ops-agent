# Small, non-root image for Cloud Run
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PORT=8080
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY agent ./agent
RUN useradd --create-home appuser
USER appuser
CMD exec uvicorn agent.main:app --host 0.0.0.0 --port ${PORT}
