#!/usr/bin/env python3
"""Persistent local Qwen3-ASR worker for ClinicLab."""

import argparse
import base64
import io
import json
import sys
import wave


PREFIX = "CLINICLAB_QWEN:"


def emit(kind, **payload):
    print(PREFIX + json.dumps({"type": kind, **payload}, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    parser.add_argument("--dtype", choices=["float32", "float16", "bfloat16"], default="float32")
    parser.add_argument("--threads", type=int, default=4)
    parser.add_argument("--max-new-tokens", type=int, default=512)
    args = parser.parse_args()

    try:
        import torch
        from qwen_asr import Qwen3ASRModel
        from qwen_asr.inference.utils import normalize_audio_input
    except Exception as exc:
        emit("error", message=f"缺少 Qwen3-ASR Python 依赖：{type(exc).__name__}: {exc}")
        return 1

    if args.device == "cuda" and not torch.cuda.is_available():
        emit("error", message="当前 PyTorch 未检测到可用的 CUDA 设备。")
        return 1

    dtype = {
        "float32": torch.float32,
        "float16": torch.float16,
        "bfloat16": torch.bfloat16,
    }[args.dtype]
    try:
        torch.set_num_threads(max(1, min(32, args.threads)))
        model = Qwen3ASRModel.from_pretrained(
            args.model_dir,
            dtype=dtype,
            device_map="cuda:0" if args.device == "cuda" else "cpu",
            local_files_only=True,
            max_inference_batch_size=1,
            max_new_tokens=max(64, min(2048, args.max_new_tokens)),
        )
    except Exception as exc:
        emit("error", message=f"无法加载 Qwen3-ASR 模型：{type(exc).__name__}: {exc}")
        return 1

    emit("ready", device=args.device, dtype=args.dtype)
    languages = {
        "zh": "Chinese",
        "en": "English",
        "yue": "Cantonese",
        "ja": "Japanese",
        "ko": "Korean",
    }
    for line in sys.stdin:
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            with wave.open(io.BytesIO(base64.b64decode(request["wav"])), "rb") as source:
                if source.getnchannels() != 1 or source.getsampwidth() != 2:
                    raise ValueError("Qwen3-ASR 输入应为单声道 16 位 PCM WAV")
                samples = source.readframes(source.getnframes())
                rate = source.getframerate()
                import numpy as np

                waveform = np.frombuffer(samples, dtype="<i2").astype("float32") / 32768.0
            audio = normalize_audio_input((waveform, rate))
            language = languages.get(request.get("language"))
            results = model.transcribe(audio=[(audio, 16000)], language=language)
            text = str(results[0].text if results else "").strip()
            emit("result", id=request_id, text=text)
        except Exception as exc:
            emit("error", id=request_id, message=f"Qwen3-ASR 推理失败：{type(exc).__name__}: {exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
