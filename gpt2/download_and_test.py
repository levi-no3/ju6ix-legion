"""Download GPT-2 to ./model and test generation. Run: python chat.py"""
import os
from transformers import AutoTokenizer, AutoModelForCausalLM, pipeline

MODEL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "model")

print(f"Downloading/loading gpt2 -> {MODEL_DIR}")
tok = AutoTokenizer.from_pretrained("gpt2", cache_dir=None)
model = AutoModelForCausalLM.from_pretrained("gpt2")
tok.save_pretrained(MODEL_DIR)
model.save_pretrained(MODEL_DIR)
print("Saved model files:", os.listdir(MODEL_DIR))

gen = pipeline("text-generation", model=model, tokenizer=tok)
out = gen("Hello, I am", max_new_tokens=30, do_sample=True, temperature=0.8, pad_token_id=tok.eos_token_id)
print("\nTEST OUTPUT:")
print(out[0]["generated_text"])
print("\nOK - GPT-2 installed and working.")
