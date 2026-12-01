import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { createEditor, Transforms, Text, Range, Editor, Node } from 'slate';
import { Slate, Editable, withReact, ReactEditor } from 'slate-react';
import './App.css';

const AI_SERVER_BASE = 'http://127.0.0.1:8000';
const HEALTH_URL = `${AI_SERVER_BASE}/health`;
const TRANSLITERATE_URL = `${AI_SERVER_BASE}/transliterate`;
const AI_SERVER_URL = `${AI_SERVER_BASE}/predict`;
const ADD_WORD_URL = `${AI_SERVER_BASE}/add-word`;
const CUSTOM_WORDS_KEY = 'kannada_custom_words';

const INITIAL_VALUE = [
  {
    type: 'paragraph',
    children: [{ text: '' }],
  },
];

/* Emblem: Kannada 'ಕ' + Open Book + Golden Quill */
const BrandEmblem = () => (
  <svg
    className="brand-emblem"
    viewBox="0 0 180 115"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    {/* Golden Quill */}
    <path
      d="M104 78 C112 52, 128 24, 152 10 C148 34, 136 56, 112 72 Z"
      fill="url(#goldGrad)"
    />
    <path
      d="M96 86 C108 66, 124 40, 148 14"
      stroke="#b7771a"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    {/* Open Book - Left Pages */}
    <path
      d="M90 92 C72 82, 46 80, 26 88 L36 70 C54 64, 76 68, 90 82 Z"
      fill="#fffaf0"
      stroke="#7b0b1f"
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M32 82 C50 75, 72 77, 88 88"
      stroke="#d4952a"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <path
      d="M39 74 C55 69, 74 72, 88 83"
      stroke="#7b0b1f"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    {/* Open Book - Right Pages */}
    <path
      d="M90 92 C108 82, 134 80, 154 88 L144 70 C126 64, 104 68, 90 82 Z"
      fill="#fffaf0"
      stroke="#7b0b1f"
      strokeWidth="3"
      strokeLinejoin="round"
    />
    <path
      d="M148 82 C130 75, 108 77, 92 88"
      stroke="#d4952a"
      strokeWidth="2.2"
      strokeLinecap="round"
    />
    <path
      d="M141 74 C125 69, 106 72, 92 83"
      stroke="#7b0b1f"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    {/* Book Spine Base */}
    <path
      d="M22 93 C48 84, 72 86, 90 98 C108 86, 132 84, 158 93"
      stroke="#7b0b1f"
      strokeWidth="4"
      strokeLinecap="round"
      fill="none"
    />
    {/* Kannada 'ಕ' */}
    <text
      x="85"
      y="64"
      textAnchor="middle"
      fill="#7b0b1f"
      fontSize="58"
      fontWeight="700"
      fontFamily="'Noto Sans Kannada', 'Nirmala UI', sans-serif"
    >
      ಕ
    </text>
    <defs>
      <linearGradient id="goldGrad" x1="104" y1="78" x2="152" y2="10" gradientUnits="userSpaceOnUse">
        <stop stopColor="#c5811c" />
        <stop offset="0.55" stopColor="#e5aa3d" />
        <stop offset="1" stopColor="#f3c563" />
      </linearGradient>
    </defs>
  </svg>
);

const App = () => {
  const editor = useMemo(() => withReact(createEditor()), []);

  const [target, setTarget] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionMode, setSuggestionMode] = useState('idle');
  const [dictionary, setDictionary] = useState(new Set());
  const [isDictionaryLoaded, setIsDictionaryLoaded] = useState(false);

  const [fontSize, setFontSize] = useState(20);
  const [spellCheckEnabled, setSpellCheckEnabled] = useState(true);
  const [serverOnline, setServerOnline] = useState(null);
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const [pendingWord, setPendingWord] = useState(null);
  const [toast, setToast] = useState('');

  const suggestionRef = useRef(null);
  const requestIdRef = useRef(0);
  const toastTimerRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const abortControllerRef = useRef(null);
  const translitCacheRef = useRef(new Map());
  const activeEnglishRef = useRef({ word: '', range: null });

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  const checkServerHealth = useCallback(async () => {
    try {
      const res = await fetch(HEALTH_URL);
      setServerOnline(res.ok);
    } catch {
      setServerOnline(false);
    }
  }, []);

  useEffect(() => {
    checkServerHealth();
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, [checkServerHealth]);

  useEffect(() => {
    fetch('/kannada_dictionary.json')
      .then((response) => {
        if (!response.ok) throw new Error('Could not find file in public/ folder');
        return response.json();
      })
      .then((data) => {
        const savedCustom = JSON.parse(localStorage.getItem(CUSTOM_WORDS_KEY) || '[]');
        setDictionary(new Set([...data, ...savedCustom]));
        setIsDictionaryLoaded(true);
      })
      .catch((error) => {
        console.error('Dictionary Load Error:', error);
        showToast('Failed to load kannada_dictionary.json');
      });
  }, [showToast]);

  // Fetch suggestions with browser cache + AbortController
  const requestTransliterationList = async (word, signal) => {
    const cached = translitCacheRef.current.get(word);
    if (cached) return cached;

    try {
      const res = await fetch(
        `${TRANSLITERATE_URL}?text=${encodeURIComponent(word)}&num=5`,
        { signal }
      );
      if (res.ok) {
        const data = await res.json();
        setServerOnline(true);
        if (data.suggestions && data.suggestions.length > 0) {
          translitCacheRef.current.set(word, data.suggestions);
          return data.suggestions;
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') return null;
      setServerOnline(false);
    }

    try {
      const res = await fetch(
        `https://inputtools.google.com/request?text=${encodeURIComponent(word)}&itc=kn-t-i0-und&num=5`,
        { signal }
      );
      const data = await res.json();
      if (data[0] === 'SUCCESS' && data[1][0][1]?.length > 0) {
        const list = data[1][0][1];
        translitCacheRef.current.set(word, list);
        return list;
      }
    } catch (err) {
      if (err.name !== 'AbortError') console.error('Transliteration error:', err);
    }
    return [];
  };

  const fetchTransliteration = async (word, reqId) => {
    if (!word) return;

    const cached = translitCacheRef.current.get(word);
    if (cached) {
      setSuggestions(cached);
      setSuggestionMode('transliterate');
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const list = await requestTransliterationList(word, controller.signal);
    if (!list || reqId !== requestIdRef.current) return;
    if (list.length > 0) {
      setSuggestions(list);
      setSuggestionMode('transliterate');
    }
  };

  const fetchNextWordPredictions = async (contextText, reqId) => {
    const cleaned = contextText.trim();
    if (!cleaned) return;
    try {
      const res = await fetch(AI_SERVER_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: cleaned, top_k: 5 }),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (reqId !== requestIdRef.current) return;
      setServerOnline(true);
      if (data.predictions && data.predictions.length > 0) {
        if (editor.selection) {
          setTarget(editor.selection);
        }
        setSuggestions(data.predictions);
        setSuggestionMode('predict');
      }
    } catch {
      setServerOnline(false);
    }
  };

  const getPlainText = useCallback(() => {
    return editor.children.map((n) => Node.string(n)).join('\n');
  }, [editor]);

  const getTextBeforeCursor = () => {
    const { selection } = editor;
    if (!selection) return '';
    const [start] = Range.edges(selection);
    const blockStart = Editor.start(editor, start.path);
    return Editor.string(editor, { anchor: blockStart, focus: start });
  };

  const handleChange = () => {
    const fullText = getPlainText();
    const trimmed = fullText.trim();
    setStats({
      words: trimmed ? trimmed.split(/\s+/).length : 0,
      chars: fullText.length,
    });

    const { selection } = editor;
    if (selection && Range.isCollapsed(selection)) {
      const [start] = Range.edges(selection);
      const textBefore = Editor.string(editor, {
        anchor: { path: start.path, offset: 0 },
        focus: start,
      });

      const match = textBefore.match(/[a-zA-Z]+$/);
      if (match) {
        const englishPart = match[0];
        const beforeRange = {
          anchor: { path: start.path, offset: start.offset - englishPart.length },
          focus: start,
        };

        // Immediately clear stale AI next-word popup when user starts typing English
        if (suggestionMode === 'predict') {
          setSuggestions([]);
          setSuggestionMode('idle');
        }

        const prevWord = activeEnglishRef.current.word;
        activeEnglishRef.current = { word: englishPart, range: beforeRange };
        setTarget(beforeRange);

        if (englishPart !== prevWord) {
          const reqId = ++requestIdRef.current;
          if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

          if (translitCacheRef.current.has(englishPart)) {
            fetchTransliteration(englishPart, reqId);
          } else {
            debounceTimerRef.current = setTimeout(() => {
              fetchTransliteration(englishPart, reqId);
            }, 90);
          }
        }
        return;
      }

      activeEnglishRef.current = { word: '', range: null };
      if (suggestionMode === 'predict' && suggestions.length > 0) {
        setTarget(selection);
        return;
      }
    }

    activeEnglishRef.current = { word: '', range: null };
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    setTarget(null);
    setSuggestions([]);
    setSuggestionMode('idle');
  };

  const insertWord = (word) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (suggestionMode === 'transliterate' && target) {
      Transforms.select(editor, target);
      Transforms.insertText(editor, word + ' ');
    } else {
      Transforms.insertText(editor, word + ' ');
    }

    activeEnglishRef.current = { word: '', range: null };
    setSuggestions([]);
    setSuggestionMode('idle');

    const reqId = ++requestIdRef.current;
    const context = getTextBeforeCursor();
    if (editor.selection) {
      setTarget(editor.selection);
    }
    fetchNextWordPredictions(context, reqId);
  };

  const handleKeyDown = useCallback(
    async (event) => {
      const { word: activeWord, range: activeRange } = activeEnglishRef.current;

      // Fast-typing commit: replace active English word on Space/Enter even if popup is still loading
      if (activeWord && activeRange && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault();
        if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);

        let topWord =
          suggestionMode === 'transliterate' && suggestions.length > 0
            ? suggestions[0]
            : translitCacheRef.current.get(activeWord)?.[0];

        if (!topWord) {
          const list = await requestTransliterationList(activeWord);
          topWord = list && list.length > 0 ? list[0] : activeWord;
        }

        Transforms.select(editor, activeRange);
        Transforms.insertText(editor, topWord + ' ');
        activeEnglishRef.current = { word: '', range: null };
        setSuggestions([]);
        setSuggestionMode('idle');

        const reqId = ++requestIdRef.current;
        const context = getTextBeforeCursor();
        if (editor.selection) setTarget(editor.selection);
        fetchNextWordPredictions(context, reqId);
        return;
      }

      if (suggestions.length > 0) {
        if (['1', '2', '3', '4', '5'].includes(event.key)) {
          const idx = parseInt(event.key, 10) - 1;
          if (idx < suggestions.length) {
            event.preventDefault();
            insertWord(suggestions[idx]);
            return;
          }
        }

        if (
          event.key === 'Escape' ||
          (suggestionMode === 'predict' && ['Backspace', ' ', 'Enter'].includes(event.key))
        ) {
          requestIdRef.current += 1;
          setSuggestions([]);
          setSuggestionMode('idle');
          setTarget(null);
        }
      }
    },
    [target, suggestions, suggestionMode, editor]
  );

  const addToDictionary = async (word) => {
    setDictionary((prev) => {
      const next = new Set(prev);
      next.add(word);
      return next;
    });

    const saved = JSON.parse(localStorage.getItem(CUSTOM_WORDS_KEY) || '[]');
    if (!saved.includes(word)) {
      localStorage.setItem(CUSTOM_WORDS_KEY, JSON.stringify([...saved, word]));
    }

    setPendingWord(null);
    try {
      const res = await fetch(ADD_WORD_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word }),
      });
      showToast(res.ok ? `Saved "${word}" to dictionary` : `Saved "${word}" locally`);
    } catch {
      showToast(`Saved "${word}" locally (server offline)`);
    }
  };

  // Spell checker: exact dictionary match + compound-word DP (min 4 chars per root)
  const isValidKannadaWord = useCallback(
    (word) => {
      if (dictionary.has(word)) return true;
      const n = word.length;
      if (n < 8) return false;

      const dp = new Array(n + 1).fill(false);
      dp[0] = true;

      for (let i = 4; i <= n; i++) {
        for (let j = 0; j <= i - 4; j++) {
          if (dp[j] && dictionary.has(word.slice(j, i))) {
            dp[i] = true;
            break;
          }
        }
      }
      return dp[n];
    },
    [dictionary]
  );

  const decorate = useCallback(
    ([node, path]) => {
      const ranges = [];
      if (!spellCheckEnabled || !isDictionaryLoaded) return ranges;

      if (Text.isText(node)) {
        const tokens = node.text.split(/(\s+)/);
        let offset = 0;

        tokens.forEach((token) => {
          if (token.trim().length > 0) {
            const cleanWord = token
              .replace(/[\u200B-\u200D\uFEFF]/g, '')
              .replace(/[.,/#!$%^&*;:{}=\-_`~()]/g, '')
              .trim();

            const isKannada = /[\u0C80-\u0CFF]/.test(cleanWord);
            if (isKannada && !isValidKannadaWord(cleanWord)) {
              ranges.push({
                anchor: { path, offset },
                focus: { path, offset: offset + token.length },
                misspelled: true,
                cleanWord,
              });
            }
          }
          offset += token.length;
        });
      }
      return ranges;
    },
    [isValidKannadaWord, isDictionaryLoaded, spellCheckEnabled]
  );

  const Leaf = ({ attributes, children, leaf }) => {
    if (leaf.misspelled) {
      return (
        <span
          {...attributes}
          className="misspelled-word"
          onClick={() => setPendingWord(leaf.cleanWord)}
          title="Click to add permanently to dictionary"
        >
          {children}
        </span>
      );
    }
    return <span {...attributes}>{children}</span>;
  };

  // Position floating suggestion bar (auto-flips above cursor if near bottom)
  useEffect(() => {
    if (target && suggestions.length > 0 && suggestionRef.current) {
      try {
        const domRange = ReactEditor.toDOMRange(editor, target);
        const rect = domRange.getBoundingClientRect();
        if (rect.top === 0 && rect.left === 0 && rect.height === 0) return;

        const popup = suggestionRef.current;
        const popupWidth = popup.offsetWidth || 320;
        const popupHeight = popup.offsetHeight || 48;

        const spaceBelow = window.innerHeight - rect.bottom;
        const top =
          spaceBelow < popupHeight + 24 && rect.top > popupHeight + 16
            ? rect.top + window.scrollY - popupHeight - 8
            : rect.bottom + window.scrollY + 8;

        const maxLeft = window.innerWidth - popupWidth - 16;
        const left = Math.max(12, Math.min(rect.left + window.scrollX, maxLeft));

        popup.style.top = `${top}px`;
        popup.style.left = `${left}px`;
      } catch {
        // Ignore transient Slate range errors
      }
    }
  }, [suggestions, target, editor]);

  const handleCopy = async () => {
    const text = getPlainText();
    if (!text.trim()) return;
    await navigator.clipboard.writeText(text);
    showToast('Copied text to clipboard');
  };

  const handleDownload = () => {
    const text = getPlainText();
    if (!text.trim()) return;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kannada-suddhi.txt';
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported kannada-suddhi.txt');
  };

  const handleClear = () => {
    const text = getPlainText();
    if (!text.trim()) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    if (abortControllerRef.current) abortControllerRef.current.abort();
    Transforms.delete(editor, {
      at: {
        anchor: Editor.start(editor, []),
        focus: Editor.end(editor, []),
      },
    });
    activeEnglishRef.current = { word: '', range: null };
    setSuggestions([]);
    setSuggestionMode('idle');
    setTarget(null);
    setPendingWord(null);
    showToast('Cleared all text');
  };

  return (
    <div className="suddhi-page">
      {/* Decorative Top-Left Maroon & Gold Wave */}
      <svg className="corner-wave top-left" viewBox="0 0 420 150" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0,0 L420,0 C310,65 185,22 0,145 Z" fill="#d99726" />
        <path d="M0,0 L398,0 C295,55 170,12 0,130 Z" fill="#740b1d" />
      </svg>

      {/* Decorative Top-Right Golden Leaf Branch */}
      <svg className="corner-leaves" viewBox="0 0 240 160" fill="none" aria-hidden="true">
        <path d="M235 5 C175 45, 115 80, 35 125" stroke="#d59a3a" strokeWidth="2.5" strokeLinecap="round" />
        <path d="M185 34 C172 18, 152 16, 138 22 C152 34, 170 40, 185 34 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M142 60 C128 42, 108 40, 94 48 C108 60, 126 66, 142 60 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M98 86 C86 68, 66 68, 52 76 C66 88, 84 92, 98 86 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M202 26 C214 44, 212 66, 200 78 C190 62, 192 42, 202 26 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M158 54 C168 72, 164 94, 150 106 C142 90, 145 70, 158 54 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M114 82 C122 100, 116 120, 100 130 C94 114, 100 96, 114 82 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
        <path d="M62 110 C42 110, 26 122, 18 138 C36 136, 52 126, 62 110 Z" stroke="#d59a3a" strokeWidth="2" fill="#f7e3b5" fillOpacity="0.45" />
      </svg>

      {/* Subtle Bottom-Right Heritage Temple Silhouette */}
      <svg className="corner-temple" viewBox="0 0 260 220" fill="none" aria-hidden="true">
        <g stroke="#c9935b" strokeWidth="1.6" opacity="0.34">
          <path d="M165 25 L175 45 L155 45 Z" />
          <rect x="148" y="45" width="34" height="14" rx="2" />
          <rect x="136" y="59" width="58" height="18" rx="2" />
          <rect x="122" y="77" width="86" height="22" rx="2" />
          <rect x="106" y="99" width="118" height="26" rx="2" />
          <rect x="86" y="125" width="154" height="36" rx="2" />
          <line x1="104" y1="125" x2="104" y2="161" />
          <line x1="126" y1="125" x2="126" y2="161" />
          <line x1="148" y1="125" x2="148" y2="161" />
          <line x1="170" y1="125" x2="170" y2="161" />
          <line x1="192" y1="125" x2="192" y2="161" />
          <line x1="214" y1="125" x2="214" y2="161" />
          <rect x="52" y="161" width="196" height="14" />
          <rect x="30" y="175" width="224" height="16" />
        </g>
      </svg>

      {/* Decorative Bottom-Right Maroon & Gold Wave */}
      <svg className="corner-wave bottom-right" viewBox="0 0 460 140" preserveAspectRatio="none" aria-hidden="true">
        <path d="M460,140 L0,140 C130,90 290,118 460,0 Z" fill="#d99726" />
        <path d="M460,140 L28,140 C152,98 302,124 460,16 Z" fill="#740b1d" />
      </svg>

      {/* Main Content */}
      <main className="suddhi-main">
        {/* Hero Brand Section */}
        <header className="hero-header">
          <BrandEmblem />
          <h1 className="hero-title">KannadaSuddhi</h1>
          <p className="hero-subtitle">AI-Based Kannada Autocorrect &amp; Spell Suggestion Tool</p>
          <div className="gold-divider" aria-hidden="true">
            <span className="divider-line" />
            <span className="divider-diamond" />
            <span className="divider-line" />
          </div>
        </header>

        {/* Subtle Status & Controls Row */}
        <div className="meta-bar">
          <div className="meta-left">
            <button
              className={`meta-pill ${serverOnline ? 'online' : 'offline'}`}
              onClick={checkServerHealth}
              title="Click to re-check local FastAPI server"
            >
              <span className="status-dot" />
              {serverOnline === null ? 'Checking AI...' : serverOnline ? 'AI Online' : 'Fallback Mode'}
            </button>
          </div>

          <div className="meta-right">
            <button
              className="mini-btn"
              onClick={() => setFontSize((s) => Math.max(15, s - 2))}
              title="Decrease font size"
            >
              A-
            </button>
            <span className="font-readout">{fontSize}px</span>
            <button
              className="mini-btn"
              onClick={() => setFontSize((s) => Math.min(32, s + 2))}
              title="Increase font size"
            >
              A+
            </button>
            <button
              className={`mini-btn ${spellCheckEnabled ? 'active' : ''}`}
              onClick={() => setSpellCheckEnabled((v) => !v)}
            >
              Spell Check: {spellCheckEnabled ? 'ON' : 'OFF'}
            </button>
          </div>
        </div>

        {/* Inline Dictionary Confirmation Banner */}
        {pendingWord && (
          <div className="dict-confirm-bar">
            <span>
              Add <strong>“{pendingWord}”</strong> permanently to your Kannada dictionary?
            </span>
            <div className="dict-confirm-actions">
              <button className="confirm-btn" onClick={() => addToDictionary(pendingWord)}>
                Add Word
              </button>
              <button className="cancel-btn" onClick={() => setPendingWord(null)}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Maroon-Bordered Writing Box */}
        <section className="writing-card">
          <div className="editor-surface" style={{ fontSize: `${fontSize}px` }}>
            <Slate editor={editor} initialValue={INITIAL_VALUE} onChange={handleChange}>
              <Editable
                className="editable-area"
                spellCheck={false}
                onKeyDown={handleKeyDown}
                renderLeaf={(props) => <Leaf {...props} />}
                decorate={decorate}
                placeholder="ಇಲ್ಲಿ ಕನ್ನಡದಲ್ಲಿ ಬರೆಯಿರಿ..."
              />
            </Slate>
          </div>

          <div className="card-footer">
            <span>
              {stats.words} {stats.words === 1 ? 'word' : 'words'} · {stats.chars} chars
            </span>
            <span className="shortcut-hint">
              <kbd>Space</kbd> accept · <kbd>1–5</kbd> pick · <kbd>CAPS</kbd> acronyms
            </span>
          </div>
        </section>

        {/* Action Buttons Row */}
        <div className="action-row">
          <button
            className="action-btn primary"
            onClick={handleCopy}
            disabled={stats.chars === 0}
          >
            Copy Text
          </button>
          <button
            className="action-btn secondary"
            onClick={handleDownload}
            disabled={stats.chars === 0}
          >
            Export .txt
          </button>
          <button
            className="action-btn outline-danger"
            onClick={handleClear}
            disabled={stats.chars === 0}
          >
            Clear All
          </button>
        </div>
      </main>

      {/* Floating Suggestion Menu */}
      {target && suggestions.length > 0 && (
        <div ref={suggestionRef} className="suggestion-popup">
          <div className="suggestion-header">
            {suggestionMode === 'predict' ? '✨ AI Next Word' : '🔤 Suggestions'}
          </div>
          {suggestions.map((sug, i) => (
            <div
              key={`${sug}-${i}`}
              className={`suggestion-item ${i === 0 && suggestionMode === 'transliterate' ? 'highlighted' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                insertWord(sug);
              }}
            >
              <kbd className="sug-key">{i + 1}</kbd>
              <span className="sug-text">{sug}</span>
            </div>
          ))}
        </div>
      )}

      {/* Toast Notification */}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
};

export default App;