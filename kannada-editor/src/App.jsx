import React, { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import { createEditor, Transforms, Text, Range, Editor } from 'slate';
import { Slate, Editable, withReact, ReactEditor } from 'slate-react';

const AI_SERVER_BASE = 'http://127.0.0.1:8000';
const AI_SERVER_URL = `${AI_SERVER_BASE}/predict`;
const ADD_WORD_URL = `${AI_SERVER_BASE}/add-word`;
const CUSTOM_WORDS_KEY = 'kannada_custom_words';

const App = () => {
  const editor = useMemo(() => withReact(createEditor()), []);

  const [target, setTarget] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionMode, setSuggestionMode] = useState('idle'); // 'idle' | 'transliterate' | 'predict'
  const [dictionary, setDictionary] = useState(new Set());
  const [isDictionaryLoaded, setIsDictionaryLoaded] = useState(false);

  const suggestionRef = useRef(null);
  const requestIdRef = useRef(0);

  const initialValue = [
    {
      type: 'paragraph',
      children: [{ text: '' }],
    },
  ];

  // 1. Load the 211k dictionary + any custom words saved in localStorage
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
        alert('Dictionary failed to load! Make sure kannada_dictionary.json is in public/.');
      });
  }, []);

  // 2. Fetch transliteration suggestions from Google Input Tools
  const fetchTransliteration = async (word, reqId) => {
    if (!word) return;
    try {
      const res = await fetch(
        `https://inputtools.google.com/request?text=${encodeURIComponent(word)}&itc=kn-t-i0-und&num=5`
      );
      const data = await res.json();
      if (reqId !== requestIdRef.current) return;
      if (data[0] === 'SUCCESS') {
        setSuggestions(data[1][0][1]);
        setSuggestionMode('transliterate');
      }
    } catch (error) {
      console.error('Transliteration error:', error);
    }
  };

  // 3. Fetch AI next-word predictions from the shared FastAPI backend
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
      if (data.predictions && data.predictions.length > 0) {
        if (editor.selection) {
          setTarget(editor.selection);
        }
        setSuggestions(data.predictions);
        setSuggestionMode('predict');
      }
    } catch {
      // Fail silently if FastAPI server isn't running
    }
  };

  // Get text in the current paragraph up to the cursor
  const getTextBeforeCursor = () => {
    const { selection } = editor;
    if (!selection) return '';
    const [start] = Range.edges(selection);
    const blockStart = Editor.start(editor, start.path);
    return Editor.string(editor, { anchor: blockStart, focus: start });
  };

  // 4. Track cursor and typing changes
  const handleChange = () => {
    const { selection } = editor;
    if (selection && Range.isCollapsed(selection)) {
      const [start] = Range.edges(selection);
      const textBefore = Editor.string(editor, {
        anchor: { path: start.path, offset: 0 },
        focus: start,
      });

      // Match only trailing English letters before the cursor (works even right after Kannada like "ಹೆಸru")
      const match = textBefore.match(/[a-zA-Z]+$/);
      if (match) {
        const englishPart = match[0];
        const beforeRange = {
          anchor: { path: start.path, offset: start.offset - englishPart.length },
          focus: start,
        };
        const reqId = ++requestIdRef.current;
        setTarget(beforeRange);
        fetchTransliteration(englishPart, reqId);
        return;
      }

      // Keep AI next-word popup anchored at the cursor
      if (suggestionMode === 'predict' && suggestions.length > 0) {
        setTarget(selection);
        return;
      }
    }
    setTarget(null);
    setSuggestions([]);
    setSuggestionMode('idle');
  };

  // 5. Insert either a transliterated word or an AI-predicted next word
  const insertWord = (word) => {
    if (suggestionMode === 'transliterate' && target) {
      Transforms.select(editor, target);
      Transforms.insertText(editor, word + ' ');
    } else {
      Transforms.insertText(editor, word + ' ');
    }

    setSuggestions([]);
    setSuggestionMode('idle');

    // Immediately predict the next word using the updated sentence context
    const reqId = ++requestIdRef.current;
    const context = getTextBeforeCursor();
    if (editor.selection) {
      setTarget(editor.selection);
    }
    fetchNextWordPredictions(context, reqId);
  };

  const handleKeyDown = useCallback(
    (event) => {
      if (suggestions.length > 0) {
        // Space or Enter accepts top transliteration
        if (suggestionMode === 'transliterate' && (event.key === ' ' || event.key === 'Enter')) {
          event.preventDefault();
          insertWord(suggestions[0]);
          return;
        }

        // Keys 1-5 select from either transliteration OR AI next-word predictions
        if (['1', '2', '3', '4', '5'].includes(event.key)) {
          const idx = parseInt(event.key, 10) - 1;
          if (idx < suggestions.length) {
            event.preventDefault();
            insertWord(suggestions[idx]);
            return;
          }
        }

        // Dismiss prediction popup if user ignores it and presses Escape, Backspace, Space, or Enter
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

  // 6. Add custom words permanently to kannada_dictionary.json via FastAPI (+ localStorage backup)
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

    try {
      await fetch(ADD_WORD_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word }),
      });
    } catch {
      console.warn('AI server offline: word saved to localStorage only.');
    }
  };

  // 7. Spell Checker Logic (exact match + multi-part Kannada compound-word support)
  const isValidKannadaWord = useCallback(
    (word) => {
      if (dictionary.has(word)) return true;

      // Dynamic programming word-break: splits into valid dictionary parts (min 2 chars each)
      const n = word.length;
      if (n < 4) return false;

      const dp = new Array(n + 1).fill(false);
      dp[0] = true;

      for (let i = 2; i <= n; i++) {
        for (let j = 0; j <= i - 2; j++) {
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
            if (isKannada && isDictionaryLoaded && !isValidKannadaWord(cleanWord)) {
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
    [isValidKannadaWord, isDictionaryLoaded]
  );

  const Leaf = ({ attributes, children, leaf }) => {
    if (leaf.misspelled) {
      return (
        <span
          {...attributes}
          onClick={() => {
            if (window.confirm(`"${leaf.cleanWord}" is not in the dictionary. Add it permanently?`)) {
              addToDictionary(leaf.cleanWord);
            }
          }}
          style={{
            textDecoration: 'underline wavy red',
            textUnderlineOffset: '3px',
            cursor: 'pointer',
          }}
          title="Click to add permanently to dictionary"
        >
          {children}
        </span>
      );
    }
    return <span {...attributes}>{children}</span>;
  };

  // 8. Position the floating suggestion menu under the cursor
  useEffect(() => {
    if (target && suggestions.length > 0 && suggestionRef.current) {
      try {
        const domRange = ReactEditor.toDOMRange(editor, target);
        const rect = domRange.getBoundingClientRect();
        if (rect.top === 0 && rect.left === 0 && rect.height === 0) return;
        suggestionRef.current.style.top = `${rect.bottom + window.scrollY + 6}px`;
        suggestionRef.current.style.left = `${rect.left + window.scrollX}px`;
      } catch {
        // Ignore transient Slate range errors while editing
      }
    }
  }, [suggestions, target, editor]);

  return (
    <div style={{ maxWidth: '800px', width: '100%', margin: '40px auto', padding: '0 20px', fontFamily: 'sans-serif', textAlign: 'left', boxSizing: 'border-box' }}>
      <h2>AI Kannada Editor</h2>
      <p style={{ color: 'gray', marginBottom: '16px' }}>
        Type English phonetics (e.g., &apos;nanna hesaru&apos;). Press Space or 1–5 to pick suggestions. After each word, AI predicts the next word automatically.
      </p>

      {!isDictionaryLoaded && (
        <p style={{ color: 'orange', fontWeight: 'bold', marginBottom: '10px' }}>
          Loading Kannada dictionary...
        </p>
      )}

      <div style={{ border: '1px solid #555', borderRadius: '6px', padding: '20px', minHeight: '220px', fontSize: '20px', position: 'relative' }}>
        <Slate editor={editor} initialValue={initialValue} onChange={handleChange}>
          <Editable
            spellCheck={false}
            onKeyDown={handleKeyDown}
            renderLeaf={(props) => <Leaf {...props} />}
            decorate={decorate}
            placeholder="Start typing in English..."
            style={{ outline: 'none', minHeight: '180px' }}
          />
        </Slate>
      </div>

      {/* Floating Suggestions Menu (Transliteration + AI Next Word) */}
      {target && suggestions.length > 0 && (
        <div
          ref={suggestionRef}
          style={{
            position: 'absolute',
            zIndex: 10,
            backgroundColor: '#1e1e1e',
            color: '#ffffff',
            border: '1px solid #444',
            boxShadow: '0 4px 12px rgba(0,0,0,0.35)',
            borderRadius: '6px',
            padding: '4px 0',
            minWidth: '180px',
          }}
        >
          <div style={{ padding: '4px 12px', fontSize: '11px', color: '#a78bfa', borderBottom: '1px solid #333' }}>
            {suggestionMode === 'predict' ? '✨ AI Next Word (Press 1–5)' : '🔤 Transliteration (Space / 1–5)'}
          </div>
          {suggestions.map((sug, i) => (
            <div
              key={i}
              onMouseDown={(e) => {
                e.preventDefault();
                insertWord(sug);
              }}
              style={{
                padding: '8px 14px',
                cursor: 'pointer',
                backgroundColor: i === 0 && suggestionMode === 'transliterate' ? '#333' : 'transparent',
                borderBottom: '1px solid #2a2a2a',
              }}
            >
              <span style={{ color: '#9ca3af', marginRight: '8px', fontSize: '13px' }}>{i + 1}.</span>
              {sug}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;