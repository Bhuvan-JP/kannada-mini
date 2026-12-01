import json
from pathlib import Path
import re
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from transformers import pipeline
import requests
import torch

app = FastAPI(title="Kannada AI Next-Word Predictor")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Reuse HTTPS connection to Google Input Tools + in-memory cache for instant lookups
HTTP_SESSION = requests.Session()
TRANSLIT_CACHE: dict[str, list[str]] = {}

# Load your existing 211k dictionary to filter out broken/partial stems
DICT_PATH = Path(__file__).parent / "kannada-editor" / "public" / "kannada_dictionary.json"
VALID_WORDS = set()
if DICT_PATH.exists():
    VALID_WORDS = set(json.loads(DICT_PATH.read_text(encoding="utf-8")))
    print(f"📖 Loaded {len(VALID_WORDS):,} dictionary words for filtering.")

# Load curated acronyms / short forms
ACRONYM_PATH = Path(__file__).parent / "acronyms.json"
ACRONYMS = {}
if ACRONYM_PATH.exists():
    ACRONYMS = json.loads(ACRONYM_PATH.read_text(encoding="utf-8"))
    print(f"🔤 Loaded {len(ACRONYMS)} acronyms from {ACRONYM_PATH.name}")

# Load bilingual English -> [Kannada transliteration, pure Kannada equivalents]
BILINGUAL_PATH = Path(__file__).parent / "bilingual_words.json"
BILINGUAL_WORDS = {}
if BILINGUAL_PATH.exists():
    raw_bilingual = json.loads(BILINGUAL_PATH.read_text(encoding="utf-8"))
    BILINGUAL_WORDS = {k.lower(): v for k, v in raw_bilingual.items()}
    print(f"🌐 Loaded {len(BILINGUAL_WORDS)} bilingual entries from {BILINGUAL_PATH.name}")

LETTER_TO_KANNADA = {
    "A": "ಎ", "B": "ಬಿ", "C": "ಸಿ", "D": "ಡಿ", "E": "ಇ",
    "F": "ಎಫ್", "G": "ಜಿ", "H": "ಎಚ್", "I": "ಐ", "J": "ಜೆ",
    "K": "ಕೆ", "L": "ಎಲ್", "M": "ಎಂ", "N": "ಎನ್", "O": "ಒ",
    "P": "ಪಿ", "Q": "ಕ್ಯೂ", "R": "ಆರ್", "S": "ಎಸ್", "T": "ಟಿ",
    "U": "ಯು", "V": "ವಿ", "W": "ಡಬ್ಲ್ಯೂ", "X": "ಎಕ್ಸ್", "Y": "ವೈ", "Z": "ಜೆಡ್",
}

# Common English roots found in everyday & tech compound words
COMPOUND_ROOTS = {
    "air", "app", "auto", "back", "ball", "bank", "base", "bed", "birth",
    "black", "blue", "board", "book", "bot", "box", "break", "card", "chat",
    "check", "class", "click", "cloud", "code", "copy", "cross", "cyber",
    "dark", "data", "day", "dead", "desk", "door", "down", "drive", "drop",
    "ear", "email", "end", "eye", "face", "fast", "feed", "file", "fire",
    "flash", "flow", "foot", "frame", "free", "front", "full", "game", "gate",
    "grid", "ground", "group", "hand", "hard", "head", "help", "high", "home",
    "hot", "house", "info", "input", "key", "land", "lap", "life", "light",
    "line", "link", "list", "live", "load", "lock", "log", "login", "mail",
    "main", "map", "mark", "master", "media", "micro", "mind", "mini", "mode",
    "moon", "multi", "name", "net", "news", "night", "note", "off", "one",
    "online", "open", "out", "output", "over", "pack", "page", "pass", "path",
    "pay", "phone", "photo", "pin", "play", "point", "pop", "port", "post",
    "power", "print", "quick", "rain", "read", "real", "ring", "road", "room",
    "run", "safe", "save", "screen", "search", "self", "server", "set",
    "share", "sheet", "shop", "short", "shot", "show", "side", "sign", "site",
    "sky", "slide", "smart", "snap", "soft", "sound", "space", "speed",
    "spell", "spot", "star", "start", "step", "stop", "store", "stream",
    "sub", "sun", "super", "swap", "sync", "system", "tab", "table", "tag",
    "task", "team", "tech", "test", "text", "time", "tool", "top", "touch",
    "track", "trade", "tree", "type", "under", "up", "user", "video", "view",
    "voice", "wall", "ware", "watch", "water", "wave", "way", "web", "week",
    "white", "wide", "wild", "wind", "wire", "wood", "word", "work", "world",
}

print("⏳ Loading l3cube-pune/kannada-bert...")
device = 0 if torch.cuda.is_available() else -1
predictor = pipeline("fill-mask", model="l3cube-pune/kannada-bert", device=device)
print(f"✅ Model ready on {'GPU' if device == 0 else 'CPU'}!")


class PredictRequest(BaseModel):
    context: str
    top_k: int = 5


class AddWordRequest(BaseModel):
    word: str


def spell_out_acronym(word: str) -> str:
    parts = [LETTER_TO_KANNADA[ch] for ch in word.upper() if ch in LETTER_TO_KANNADA]
    result = ""
    for i, part in enumerate(parts):
        result += part
        # Insert ZWNJ after halant (್) so letters don't merge into awkward conjuncts
        if part.endswith("್") and i < len(parts) - 1:
            result += "\u200c"
    return result


def split_english_compound(word: str) -> str | None:
    # 1. CamelCase hint (e.g., "codeWord" -> "code Word")
    camel = re.sub(r"([a-z])([A-Z])", r"\1 \2", word)
    if " " in camel:
        return camel

    # 2. Lowercase compound split (min 3 chars per part to avoid breaking Kannada words)
    lower = word.lower()
    if len(lower) >= 6 and lower.isalpha():
        for i in range(3, len(lower) - 2):
            left, right = lower[:i], lower[i:]
            if left in COMPOUND_ROOTS and right in COMPOUND_ROOTS:
                return f"{left} {right}"
    return None


def join_kannada_parts(phrase: str) -> str:
    parts = phrase.split()
    if len(parts) <= 1:
        return phrase
    result = parts[0]
    for part in parts[1:]:
        # Insert ZWNJ after halant (್) so consonants don't merge into awkward conjuncts
        if result.endswith("್"):
            result += "\u200c" + part
        else:
            result += part
    return result


def edit_distance_le(a: str, b: str, max_dist: int) -> bool:
    """Fast check whether Levenshtein edit distance between a and b is <= max_dist."""
    if abs(len(a) - len(b)) > max_dist:
        return False
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        curr = [i] + [0] * len(b)
        row_min = i
        for j, cb in enumerate(b, 1):
            cost = 0 if ca == cb else 1
            curr[j] = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
            if curr[j] < row_min:
                row_min = curr[j]
        if row_min > max_dist:
            return False
        prev = curr
    return prev[-1] <= max_dist


def find_fuzzy_bilingual(word: str) -> list[str]:
    """Match misspelled English words (e.g., 'mobiile' -> 'mobile', 'calculater' -> 'calculator')."""
    if len(word) < 5 or not word.isalpha():
        return []
    # Allow 1 typo for 5–7 letter words, up to 2 typos for 8+ letter words
    max_dist = 1 if len(word) < 8 else 2
    best_match = None
    best_len_diff = 99
    for key in BILINGUAL_WORDS:
        if len(key) < 5:
            continue
        if edit_distance_le(word, key, max_dist):
            diff = abs(len(word) - len(key))
            if diff < best_len_diff:
                best_len_diff = diff
                best_match = key
                if diff == 0:
                    break
    return BILINGUAL_WORDS[best_match] if best_match else []


@app.get("/health")
def health():
    return {"status": "ok", "model": "l3cube-pune/kannada-bert"}


@app.get("/transliterate")
def transliterate_with_acronyms(text: str, num: int = 5):
    word = text.strip()
    if not word:
        return {"suggestions": []}

    cache_key = f"{word}:{num}"
    if cache_key in TRANSLIT_CACHE:
        return {"suggestions": TRANSLIT_CACHE[cache_key]}

    lower = word.lower()
    upper = word.upper()
    is_all_caps = word.isupper() and len(word) >= 2
    custom_suggestions = []
    spaced_compound = None
    fuzzy_matched = False

    # 1. Exact match in acronyms.json (prioritize acronyms for ALL CAPS or non-bilingual words)
    if upper in ACRONYMS and (is_all_caps or lower not in BILINGUAL_WORDS):
        custom_suggestions.extend(ACRONYMS[upper])
    # 2. Exact match in bilingual_words.json (transliteration + native Kannada)
    elif lower in BILINGUAL_WORDS:
        custom_suggestions.extend(BILINGUAL_WORDS[lower])
    # 3. Automatic fallback for ANY unknown ALL-CAPS short form (2-6 letters)
    elif is_all_caps and 2 <= len(word) <= 6 and word.isalpha():
        spelled = spell_out_acronym(word)
        if spelled:
            custom_suggestions.extend([spelled, upper])
    # 4. Fuzzy typo match in bilingual_words.json (e.g., "mobiile" -> "mobile")
    else:
        fuzzy_hits = find_fuzzy_bilingual(lower)
        if fuzzy_hits:
            custom_suggestions.extend(fuzzy_hits)
            fuzzy_matched = True
        else:
            # 5. Split English compound words (e.g., "codeword" or "codeWord" -> "ಕೋಡ್‌ವರ್ಡ್")
            spaced_compound = split_english_compound(word)
            if spaced_compound:
                try:
                    res = HTTP_SESSION.get(
                        "https://inputtools.google.com/request",
                        params={"text": spaced_compound, "itc": "kn-t-i0-und", "num": 3},
                        timeout=1.5,
                    )
                    data = res.json()
                    if data[0] == "SUCCESS":
                        for phrase in data[1][0][1]:
                            joined = join_kannada_parts(phrase)
                            if joined not in custom_suggestions:
                                custom_suggestions.append(joined)
                except Exception:
                    pass

    # 6. Fetch normal phonetic suggestions via pooled HTTPS session (skip if local matches already fill num)
    google_suggestions = []
    if len(custom_suggestions) < num:
        try:
            res = HTTP_SESSION.get(
                "https://inputtools.google.com/request",
                params={"text": word, "itc": "kn-t-i0-und", "num": num},
                timeout=1.5,
            )
            data = res.json()
            if data[0] == "SUCCESS":
                google_suggestions = data[1][0][1]
        except Exception:
            pass

    # Filter out broken phonetic variants (e.g., "ತಂತ್ರಜ್ನಾನ", "ತಂತ್ರಜ್ಞಾನ್")
    # when valid dictionary words exist, while preserving proper nouns/prefixes
    if VALID_WORDS and google_suggestions:
        valid_google = [w for w in google_suggestions if w in VALID_WORDS]
        other_google = [w for w in google_suggestions if w not in VALID_WORDS]
        google_suggestions = valid_google if valid_google else other_google[:3]

    # Prioritize bilingual matches, fuzzy typo matches, ALL CAPS acronyms, 3+ letter acronyms, or split compounds;
    # keep normal word first for short lowercase acronym collisions (e.g., "ai" -> "ಐ")
    if (
        lower in BILINGUAL_WORDS
        or fuzzy_matched
        or is_all_caps
        or (upper in ACRONYMS and len(word) >= 3)
        or (spaced_compound is not None and custom_suggestions)
    ):
        combined = custom_suggestions + google_suggestions
    else:
        combined = google_suggestions[:1] + custom_suggestions + google_suggestions[1:]

    final = []
    for item in combined:
        if item not in final:
            final.append(item)
        if len(final) >= num:
            break

    # Cache up to 2,000 recent lookups in memory
    if final:
        if len(TRANSLIT_CACHE) > 2000:
            TRANSLIT_CACHE.clear()
        TRANSLIT_CACHE[cache_key] = final

    return {"suggestions": final}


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
        TRANSLIT_CACHE.clear()
        if DICT_PATH.exists():
            sorted_words = sorted(VALID_WORDS)
            DICT_PATH.write_text(
                json.dumps(sorted_words, ensure_ascii=False),
                encoding="utf-8",
            )
            print(f"➕ Permanently added '{word}' to {DICT_PATH.name}")
    return {"status": "added", "word": word, "total_words": len(VALID_WORDS)}