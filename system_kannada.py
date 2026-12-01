import ctypes
from ctypes import wintypes
import keyboard
import pyperclip
import requests
import threading
import time
import tkinter as tk

AI_SERVER_BASE = "http://127.0.0.1:8000"
TRANSLITERATE_URL = f"{AI_SERVER_BASE}/transliterate"
AI_SERVER_URL = f"{AI_SERVER_BASE}/predict"


# --- Windows API for Caret (Cursor) Tracking ---
class GUITHREADINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD), ("flags", wintypes.DWORD),
        ("hwndActive", wintypes.HWND), ("hwndFocus", wintypes.HWND),
        ("hwndCapture", wintypes.HWND), ("hwndMenuOwner", wintypes.HWND),
        ("hwndMoveSize", wintypes.HWND), ("hwndCaret", wintypes.HWND),
        ("rcCaret", wintypes.RECT),
    ]


def get_caret_position():
    try:
        gui_info = GUITHREADINFO(cbSize=ctypes.sizeof(GUITHREADINFO))
        hwnd_active = ctypes.windll.user32.GetForegroundWindow()
        thread_id = ctypes.windll.user32.GetWindowThreadProcessId(hwnd_active, None)
        ctypes.windll.user32.GetGUIThreadInfo(thread_id, ctypes.byref(gui_info))
        if gui_info.hwndCaret:
            pt = wintypes.POINT(gui_info.rcCaret.left, gui_info.rcCaret.bottom)
            ctypes.windll.user32.ClientToScreen(gui_info.hwndCaret, ctypes.byref(pt))
            return pt.x, pt.y
    except Exception:
        pass
    return None


# --- Global State ---
enabled = True
typed_buffer = ""
sentence_history = []
suggestions = []
mode = "idle"  # "idle" | "transliterate" | "predict"
is_processing = False
display_text = ""
window_x, window_y = 20, 70
request_seq = 0


# --- 1. Transliteration + Acronyms (FastAPI with Google Input Tools Fallback) ---
def fetch_transliteration(word, seq):
    global suggestions, display_text, mode
    if not word.strip():
        suggestions = []
        mode = "idle"
        display_text = ""
        return

    # Try local FastAPI server first (handles acronyms + Google Input Tools)
    try:
        res = requests.get(
            TRANSLITERATE_URL,
            params={"text": word, "num": 5},
            timeout=2,
        )
        if res.ok:
            data = res.json()
            if seq != request_seq or word != typed_buffer:
                return
            sugs = data.get("suggestions", [])
            if sugs:
                suggestions = sugs
                mode = "transliterate"
                sug_str = "   ".join([f"{i+1}:{s}" for i, s in enumerate(suggestions)])
                display_text = f" {word} ➜ {sug_str} "
                return
    except Exception:
        pass  # Fall back to Google Input Tools if FastAPI is offline

    # Direct Google Input Tools fallback
    try:
        res = requests.get(
            "https://inputtools.google.com/request",
            params={"text": word, "itc": "kn-t-i0-und", "num": 5},
            timeout=2,
        )
        data = res.json()
        if seq != request_seq or word != typed_buffer:
            return
        if data[0] == "SUCCESS":
            suggestions = data[1][0][1]
            mode = "transliterate"
            sug_str = "   ".join([f"{i+1}:{s}" for i, s in enumerate(suggestions)])
            display_text = f" {word} ➜ {sug_str} "
    except Exception:
        if seq == request_seq:
            display_text = " ⚠️ Transliteration offline "


# --- 2. AI Next-Word Prediction (Local FastAPI Server) ---
def fetch_next_word_predictions(context_words, seq):
    global suggestions, display_text, mode
    if not context_words:
        return
    try:
        res = requests.post(
            AI_SERVER_URL,
            json={"context": " ".join(context_words[-10:]), "top_k": 5},
            timeout=2,
        )
        data = res.json()
        if seq != request_seq or typed_buffer:
            return
        preds = data.get("predictions", [])
        if preds:
            suggestions = preds
            mode = "predict"
            sug_str = "   ".join([f"{i+1}:{s}" for i, s in enumerate(preds)])
            display_text = f" ✨ Next: {sug_str} "
    except Exception:
        pass  # Fail silently if FastAPI server isn't running


# --- 3. Safe Clipboard Text Replacement ---
def replace_text(word_to_paste, backspaces_count, trailing_key=None, trigger_predict=True):
    global is_processing, request_seq
    keyboard.unhook_all()

    old_clipboard = pyperclip.paste()
    pyperclip.copy(word_to_paste)

    for _ in range(backspaces_count):
        keyboard.send("backspace")

    time.sleep(0.04)
    keyboard.send("ctrl+v")
    time.sleep(0.04)

    if trailing_key:
        keyboard.send(trailing_key)

    time.sleep(0.04)
    pyperclip.copy(old_clipboard)

    keyboard.hook(on_key_event)
    is_processing = False

    if trigger_predict and sentence_history:
        request_seq += 1
        pos = get_caret_position()
        if pos:
            update_window_pos(pos)
        threading.Thread(
            target=fetch_next_word_predictions,
            args=(list(sentence_history), request_seq),
            daemon=True,
        ).start()


def update_window_pos(pos):
    global window_x, window_y
    window_x, window_y = pos[0] + 10, pos[1] + 22


# --- 4. Keyboard Interception ---
def on_key_event(event):
    global typed_buffer, sentence_history, suggestions, mode
    global is_processing, display_text, request_seq

    if not enabled or is_processing or event.event_type != keyboard.KEY_DOWN:
        return

    # Ignore Ctrl / Alt shortcuts (Ctrl+C, Ctrl+V, Ctrl+S, Alt+Tab, etc.)
    if keyboard.is_pressed("ctrl") or keyboard.is_pressed("alt"):
        return

    key = event.name

    # Space / Enter commits the top transliteration suggestion
    if key in ("space", "enter"):
        if mode == "transliterate" and typed_buffer.strip() and suggestions:
            is_processing = True
            word = suggestions[0]
            eng_len = len(typed_buffer)

            typed_buffer = ""
            suggestions = []
            mode = "idle"
            display_text = ""

            if key == "space":
                sentence_history.extend(word.split())
                sentence_history = sentence_history[-12:]
                threading.Thread(
                    target=replace_text,
                    args=(word, eng_len + 1, "space", True),
                    daemon=True,
                ).start()
            else:
                sentence_history = []
                threading.Thread(
                    target=replace_text,
                    args=(word, eng_len + 1, "enter", False),
                    daemon=True,
                ).start()
            return
        elif key == "enter":
            sentence_history = []
            suggestions = []
            mode = "idle"
            display_text = ""
        return

    # Number keys 1-5 select either a transliteration OR an AI next-word prediction
    if key in ("1", "2", "3", "4", "5") and suggestions:
        idx = int(key) - 1
        if idx < len(suggestions):
            is_processing = True
            word = suggestions[idx]
            current_mode = mode
            eng_len = len(typed_buffer)

            typed_buffer = ""
            suggestions = []
            mode = "idle"
            display_text = ""

            sentence_history.extend(word.split())
            sentence_history = sentence_history[-12:]

            if current_mode == "transliterate":
                # Delete English letters + the digit key that Notepad just received
                threading.Thread(
                    target=replace_text,
                    args=(word, eng_len + 1, "space", True),
                    daemon=True,
                ).start()
            else:
                # Predict mode: delete only the digit key (1 char), paste word + space
                threading.Thread(
                    target=replace_text,
                    args=(word, 1, "space", True),
                    daemon=True,
                ).start()
            return

    # Backspace updates buffer or dismisses prediction bar
    if key == "backspace":
        if typed_buffer:
            typed_buffer = typed_buffer[:-1]
            request_seq += 1
            threading.Thread(
                target=fetch_transliteration,
                args=(typed_buffer, request_seq),
                daemon=True,
            ).start()
        else:
            suggestions = []
            mode = "idle"
            display_text = ""
        return

    # English alphabet letters -> preserve case (Shift / Caps Lock) for acronym detection
    if len(key) == 1 and key.isascii() and key.isalpha():
        caps_on = bool(ctypes.windll.user32.GetKeyState(0x14) & 1)
        shift_on = keyboard.is_pressed("shift")
        char = key.upper() if (caps_on ^ shift_on) else key.lower()
        typed_buffer += char
        request_seq += 1
        pos = get_caret_position()
        if pos:
            update_window_pos(pos)
        threading.Thread(
            target=fetch_transliteration,
            args=(typed_buffer, request_seq),
            daemon=True,
        ).start()
        return

    # Sentence-ending punctuation or navigation resets context
    if key in (".", "?", "!", "up", "down", "left", "right", "esc", "tab"):
        typed_buffer = ""
        suggestions = []
        mode = "idle"
        display_text = ""
        if key in (".", "?", "!", "esc"):
            sentence_history = []


# --- 5. Floating Control Pill + Suggestion Popup ---
root = tk.Tk()
root.title("Kannada IME Toggle")
root.attributes("-topmost", True)
root.overrideredirect(True)
root.geometry("+20+20")
root.configure(bg="#252526")


def toggle_ime():
    global enabled, typed_buffer, suggestions, mode, display_text
    enabled = not enabled
    if not enabled:
        typed_buffer = ""
        suggestions = []
        mode = "idle"
        display_text = ""
    toggle_btn.config(
        text="🟢 KN: ON" if enabled else "⚪ KN: OFF",
        bg="#1e7e34" if enabled else "#555555",
    )


def quit_app():
    keyboard.unhook_all()
    root.destroy()


toggle_btn = tk.Button(
    root,
    text="🟢 KN: ON",
    command=toggle_ime,
    font=("Segoe UI", 9, "bold"),
    fg="white",
    bg="#1e7e34",
    relief="flat",
    padx=10,
    pady=4,
    cursor="hand2",
)
toggle_btn.pack(side="left")

close_btn = tk.Button(
    root,
    text="✕",
    command=quit_app,
    font=("Segoe UI", 9, "bold"),
    fg="#cccccc",
    bg="#252526",
    relief="flat",
    padx=8,
    pady=4,
    cursor="hand2",
)
close_btn.pack(side="left")

# Separate popup window for cursor-following suggestions
popup = tk.Toplevel(root)
popup.attributes("-topmost", True)
popup.overrideredirect(True)
popup.configure(bg="#1e1e1e")

sug_label = tk.Label(
    popup,
    text="",
    font=("Segoe UI", 12, "bold"),
    fg="#ffffff",
    bg="#1e1e1e",
    padx=12,
    pady=6,
)
sug_label.pack()


def update_ui():
    if enabled and display_text:
        sug_label.config(text=display_text)
        popup.geometry(f"+{window_x}+{window_y}")
    else:
        popup.geometry("+-3000+-3000")
    root.after(25, update_ui)


keyboard.hook(on_key_event)
update_ui()
root.mainloop()