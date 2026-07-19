from __future__ import annotations

import asyncio
import os
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from melo.api import TTS
from pydantic import BaseModel, Field

LANGUAGE = os.getenv("MELOTTS_LANGUAGE", "KR")
DEVICE = os.getenv("MELOTTS_DEVICE", "cpu")
DEFAULT_SPEED = float(os.getenv("MELOTTS_SPEED", "1.0"))
MAX_TEXT_LENGTH = int(os.getenv("MELOTTS_MAX_TEXT_LENGTH", "500"))

model: TTS | None = None
speaker_id: int | None = None
inference_lock = asyncio.Lock()


class SynthesisRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_LENGTH)
    speed: float = Field(default=DEFAULT_SPEED, ge=0.1, le=3.0)


def load_model() -> None:
    global model, speaker_id
    loaded = TTS(language=LANGUAGE, device=DEVICE)
    speakers = loaded.hps.data.spk2id
    preferred = os.getenv("MELOTTS_SPEAKER", LANGUAGE)
    try:
        speaker_id = speakers[preferred]
    except (KeyError, TypeError) as error:
        raise RuntimeError(f"unknown MeloTTS speaker: {preferred}") from error
    model = loaded


def warm_up_model() -> None:
    if model is None or speaker_id is None:
        raise RuntimeError("MeloTTS model is not loaded")

    with tempfile.TemporaryDirectory(prefix="melotts-warmup-") as directory:
        output_path = Path(directory) / "warmup.wav"
        model.tts_to_file("안녕하세요.", speaker_id, str(output_path), DEFAULT_SPEED)


@asynccontextmanager
async def lifespan(_: FastAPI):
    await asyncio.to_thread(load_model)
    await asyncio.to_thread(warm_up_model)
    yield


app = FastAPI(title="MeloTTS Service", version="1.0.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, str]:
    if model is None or speaker_id is None:
        raise HTTPException(status_code=503, detail="model is not ready")
    return {"status": "ok", "language": LANGUAGE, "device": DEVICE}


@app.post("/synthesize", response_class=Response)
async def synthesize(request: SynthesisRequest) -> Response:
    if model is None or speaker_id is None:
        raise HTTPException(status_code=503, detail="model is not ready")

    text = request.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="text must not be blank")

    async with inference_lock:
        with tempfile.TemporaryDirectory(prefix="melotts-") as directory:
            output_path = Path(directory) / "speech.wav"
            try:
                await asyncio.to_thread(
                    model.tts_to_file,
                    text,
                    speaker_id,
                    str(output_path),
                    request.speed,
                )
            except (KeyError, ValueError) as error:
                raise HTTPException(status_code=422, detail="text cannot be synthesized") from error
            audio = output_path.read_bytes()

    return Response(content=audio, media_type="audio/wav")
