"""GPT-2 worker for Ju6ix Legion.

Protocol (stdin/stdout, one JSON object per line):
  in : {"id":1,"prompt":"...","max_new_tokens":128,"temperature":0.8}
  out: {"id":1,"type":"token","text":"..."}
       {"id":1,"type":"done","finish_reason":"stop","input_tokens":12,"output_tokens":40}
       {"id":1,"type":"error","error":"..."}
       {"type":"ready"}   (sent once after the model loads)

Model dir resolution: $GPT2_MODEL_DIR, else <this file>/model, else "gpt2".
A candidate only counts as a local model dir if it exists and contains
config.json; a path-like value that is missing (e.g. an installed app
without bundled weights) falls back to the "gpt2" Hugging Face repo id
instead of being handed to transformers as a bogus repo id.
"""
import json
import os
import re
import sys

CONTEXT_LIMIT = 1024


def log(*args):
    print(*args, file=sys.stderr, flush=True)


_REPO_ID_RE = re.compile(r"^(?:[\w.-]+/)?[\w.-]+$")


def _is_local_model(path: str) -> bool:
    return os.path.isfile(os.path.join(path, "config.json"))


def _looks_like_path(value: str) -> bool:
    # Windows absolute/drive-relative (C:\... / C:/... / C:...), UNC,
    # POSIX absolute, ./ or ../ relative, or a separator value that is
    # not a valid repo id. Repo ids never contain ':' or '\'.
    if ":" in value or "\\" in value:
        return True
    if value.startswith(("/", "./", "../")) or value in (".", ".."):
        return True
    if "/" in value and not _REPO_ID_RE.match(value):
        return True
    return False


def resolve_model_dir() -> str:
    env = os.environ.get("GPT2_MODEL_DIR", "").strip()
    if env:
        if _is_local_model(env):
            return env
        if _looks_like_path(env):
            # Absolute/relative path that does not contain a model
            # (installed app without bundled weights). Handing this to
            # transformers makes it validate it as a repo id and fail
            # with "Repo id must use alphanumeric chars...". Fall
            # through to the local model / Hub fallback below.
            log(f"GPT2_MODEL_DIR {env!r} has no config.json; falling back to 'gpt2'.")
        else:
            # Bare repo id such as "gpt2" or "openai-community/gpt2".
            return env
    here = os.path.dirname(os.path.abspath(__file__))
    local = os.path.join(here, "model")
    if _is_local_model(local):
        return local
    return "gpt2"


def main() -> int:
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"type": "error", "error": f"GPT-2 runtime unavailable: {exc}"}), flush=True)
        return 1

    model_dir = resolve_model_dir()
    try:
        tokenizer = AutoTokenizer.from_pretrained(model_dir)
        model = AutoModelForCausalLM.from_pretrained(model_dir)
        model.eval()
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"type": "error", "error": f"Could not load GPT-2 from {model_dir}: {exc}"}), flush=True)
        return 1

    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    print(json.dumps({"type": "ready", "model_dir": model_dir}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        req_id = req.get("id")
        prompt = str(req.get("prompt") or "")
        max_new = int(req.get("max_new_tokens") or 256)
        max_new = max(1, min(max_new, 1024))
        temperature = float(req.get("temperature") if req.get("temperature") is not None else 0.8)

        try:
            inputs = tokenizer(prompt, return_tensors="pt", truncation=True, max_length=CONTEXT_LIMIT)
            input_len = int(inputs["input_ids"].shape[1])
            kwargs = {
                "max_new_tokens": max_new,
                "pad_token_id": tokenizer.eos_token_id,
            }
            if temperature > 0:
                kwargs["do_sample"] = True
                kwargs["temperature"] = temperature
                kwargs["top_p"] = 0.95
            else:
                kwargs["do_sample"] = False

            generated_ids = []
            streamer = None
            try:
                from transformers import TextIteratorStreamer
                from threading import Thread

                streamer = TextIteratorStreamer(tokenizer, skip_prompt=True, skip_special_tokens=True)
                thread = Thread(
                    target=lambda: model.generate(**inputs, streamer=streamer, **kwargs),
                    daemon=True,
                )
                thread.start()
                for text in streamer:
                    if text:
                        generated_ids.append(text)
                        print(json.dumps({"id": req_id, "type": "token", "text": text}), flush=True)
                thread.join()
                output_text = "".join(generated_ids)
            except Exception:
                # Fallback: non-streaming generation.
                out = model.generate(**inputs, **kwargs)
                output_text = tokenizer.decode(out[0][input_len:], skip_special_tokens=True)
                if output_text:
                    print(json.dumps({"id": req_id, "type": "token", "text": output_text}), flush=True)

            print(
                json.dumps(
                    {
                        "id": req_id,
                        "type": "done",
                        "finish_reason": "stop",
                        "input_tokens": input_len,
                        "output_tokens": max(0, len(tokenizer(output_text)["input_ids"]) if output_text else 0),
                    }
                ),
                flush=True,
            )
        except Exception as exc:  # noqa: BLE001
            print(json.dumps({"id": req_id, "type": "error", "error": str(exc)}), flush=True)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
