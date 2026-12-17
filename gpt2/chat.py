"""Interactive GPT-2 chat. Usage: python chat.py  (Ctrl+C to quit)"""
import os
from transformers import AutoTokenizer, AutoModelForCausalLM, pipeline

MODEL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "model")
tok = AutoTokenizer.from_pretrained(MODEL_DIR)
model = AutoModelForCausalLM.from_pretrained(MODEL_DIR)
gen = pipeline("text-generation", model=model, tokenizer=tok)

print("GPT-2 ready. Type a prompt, Ctrl+C to quit.\n")
try:
    while True:
        prompt = input("You: ").strip()
        if not prompt:
            continue
        out = gen(prompt, max_new_tokens=60, do_sample=True, temperature=0.8, top_p=0.95, pad_token_id=tok.eos_token_id)
        print("GPT-2:", out[0]["generated_text"][len(prompt):].strip(), "\n")
except KeyboardInterrupt:
    print("\nBye.")
