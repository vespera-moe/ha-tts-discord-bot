FROM python:3.9-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HF_HOME=/models/huggingface \
    MELOTTS_LANGUAGE=KR \
    MELOTTS_DEVICE=cpu

WORKDIR /service

RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential git libsndfile1 espeak-ng \
    && rm -rf /var/lib/apt/lists/*

COPY services/melotts/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt \
    && python -m unidic download

COPY services/melotts/app ./app

RUN useradd --system --uid 10001 --create-home --home-dir /home/melotts melotts \
    && mkdir -p /models/huggingface \
    && chown -R melotts:melotts /models /service /home/melotts

USER melotts

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
