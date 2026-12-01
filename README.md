# AI Kannada Editor & System-Wide IME

A cross-platform Kannada typing suite combining a **React + Slate.js web editor** and a **Windows system-wide desktop IME** backed by a shared local **FastAPI + Kannada BERT** AI server.

## Features

- **Phonetic Transliteration:** Type Kannada using English phonetics (e.g., `nanna hesaru` -> `ನನ್ನ ಹೆಸರು`) via Google Input Tools, including partial-word editing.
- **Acronym & Short-Form Support:** Understands curated short forms (`AI`, `AIML`, `CS`, `DBMS`, `VTU`, etc.) from `acronyms.json` and automatically spells out any unlisted ALL-CAPS acronym in Kannada script.
- **Context-Aware Next-Word Prediction:** Uses `l3cube-pune/kannada-bert` locally to predict the next Kannada word after every committed word, with repetition filtering and dictionary-based stem verification.
- **Compound-Word Spell Checker:** Validates Kannada text against a 211k+ word dictionary (`kannada_dictionary.json`) using dynamic-programming word-break logic for multi-part compound words (*samasa*).
- **Permanent Custom Dictionary:** Click any red-underlined word in the web editor to permanently add it to `kannada_dictionary.json` via `/add-word`.
- **Windows System-Wide IME:** Type Kannada in Notepad, browsers, or any desktop app with a floating cursor-tracking suggestion bar and quick ON/OFF toggle.

## Project Structure

```text
.
├── ai_server.py                          # Shared FastAPI backend
├── system_kannada.py                     # Windows system-wide IME (tkinter + keyboard hook)
├── acronyms.json                         # Curated short-form to Kannada mappings
├── requirements.txt                      # Python dependencies
└── kannada-editor/                       # React + Vite + Slate.js web editor
    ├── public/
    │   └── kannada_dictionary.json       # 211k+ Kannada word dataset
    ├── src/
    │   └── App.jsx                       # Editor UI, transliteration, predictions, spell-checker
    └── package.json
```

## Setup & Installation

```bash
git clone [https://github.com/Bhuvan-JP/kannada-mini.git](https://github.com/Bhuvan-JP/kannada-mini.git)
cd kannada-mini
pip install -r requirements.txt
cd kannada-editor && npm install && cd ..
```

## Running the Project

1. **Start the AI Backend Server** (from project root):
   ```bash
   uvicorn ai_server:app --host 127.0.0.1 --port 8000
   ```
2. **Start the Web Editor** (in a second terminal):
   ```bash
   cd kannada-editor
   npm run dev
   ```
3. **Start the Windows Desktop IME** (in a third terminal):
   ```bash
   python system_kannada.py
   ```

## Controls & Shortcuts

| Action | Shortcut |
| :--- | :--- |
| Accept top transliteration | `Space` or `Enter` |
| Pick specific suggestion or AI next-word | `1` - `5` |
| Dismiss suggestion popup | `Esc` |
| Trigger acronym mode | Type in **ALL CAPS** (`AI`, `AIML`, `CS`, `DSA`) |
| Add missing word to dictionary (Web) | Click the red-underlined word and confirm |