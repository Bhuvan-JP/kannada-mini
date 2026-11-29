import json
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from transformers import pipeline
import torch

app = FastAPI(title="Kannada AI Next-Word Predictor")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Load your existing 211k dictionary to filter out broken/partial stems
DICT_PATH = Path(__file__).parent / "kannada-editor" / "public" / "kannada_dictionary.json"
VALID_WORDS = set()
if DICT_PATH.exists():
    VALID_WORDS = set(json.loads(DICT_PATH.read_text(encoding="utf-8")))
    print(f"📖 Loaded {len(VALID_WORDS):,} dictionary words for filtering.")

print("⏳ Loading l3cube-pune/kannada-bert...")
device = 0 if torch.cuda.is_available() else -1
predictor = pipeline("fill-mask", model="l3cube-pune/kannada-bert", device=device)
print(f"✅ Model ready on {'GPU' if device == 0 else 'CPU'}!")


class PredictRequest(BaseModel):
    context: str
    top_k: int = 5


class AddWordRequest(BaseModel):
    word: str


@app.get("/health")
def health():
    return {"status": "ok", "model": "l3cube-pune/kannada-bert"}


@app.post("/predict")
def predict_next_word(req: PredictRequest):
    words = req.context.strip().split()[-12:]
    if not words:
        return {"predictions": []}

    last_word = words[-1]
    recent_words = set(words[-3:])

    # Adding a period after [MASK] gives BERT a proper right-side boundary
    masked_input = f"{' '.join(words)} [MASK] ."
    results = predictor(masked_input, top_k=30)

    predictions = []
    for item in results:
        token = item["token_str"].strip()
        if token.startswith("##") or len(token) < 2:
            continue
        if not any("\u0C80" <= ch <= "\u0CFF" for ch in token):
            continue
        # Prevent repeating the exact word just typed (or looping recent words)
        if token == last_word or token in recent_words:
            continue
        # Skip incomplete stems if dictionary is available
        if VALID_WORDS and token not in VALID_WORDS:
            continue
        if token not in predictions:
            predictions.append(token)
        if len(predictions) >= req.top_k:
            break

    return {"predictions": predictions}


@app.post("/add-word")
def add_word_to_dataset(req: AddWordRequest):
    word = req.word.strip()
    if not word:
        return {"status": "ignored"}

    if word not in VALID_WORDS:
        VALID_WORDS.add(word)
        if DICT_PATH.exists():
            sorted_words = sorted(VALID_WORDS)
            DICT_PATH.write_text(
                json.dumps(sorted_words, ensure_ascii=False),
                encoding="utf-8",
            )
            print(f"➕ Permanently added '{word}' to {DICT_PATH.name}")
    return {"status": "added", "word": word, "total_words": len(VALID_WORDS)}