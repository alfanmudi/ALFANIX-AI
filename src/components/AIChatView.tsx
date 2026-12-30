import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  Copy,
  Loader2,
  Mic,
  Square,
  Volume2,
  VolumeX,
  Zap,
  Sparkles,
  Brain,
  Trash2,
} from 'lucide-react';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import { ALFINIX_ICON_URL, type ChatMessage, type ModelMode } from '../types';
import { MarkdownText } from './MarkdownText';

const STARTERS = [
  {
    title: 'Draft a launch strategy',
    prompt: 'Create a practical 30-day launch plan for an AI mobile web app targeting early adopters.',
  },
  {
    title: 'Debug a TypeScript function',
    prompt: 'Show me how to write a strongly typed retry wrapper with exponential backoff in TypeScript.',
  },
  {
    title: 'Summarize a complex topic',
    prompt: 'Explain how Progressive Web App service workers cache assets and handle offline requests.',
  },
  {
    title: 'Write a crisp message',
    prompt: 'Help me write a short, friendly welcome message for first-time users joining my product.',
  },
];

const MODE_OPTIONS: Array<{ id: ModelMode; label: string; icon: typeof Zap }> = [
  { id: 'fast', label: 'Fast', icon: Zap },
  { id: 'balanced', label: 'Balanced', icon: Sparkles },
  { id: 'deep', label: 'Deep', icon: Brain },
];

interface AIChatViewProps {
  conversationTitle: string;
  messages: ChatMessage[];
  modelMode: ModelMode;
  onChangeMode: (mode: ModelMode) => void;
  onSendMessage: (text: string) => Promise<void>;
  onStopStreaming: () => void;
  onClearConversation?: () => void;
  isStreaming: boolean;
  error: string | null;
  onDismissError: () => void;
}

export function AIChatView({
  conversationTitle,
  messages,
  modelMode,
  onChangeMode,
  onSendMessage,
  onStopStreaming,
  onClearConversation,
  isStreaming,
  error,
  onDismissError,
}: AIChatViewProps) {
  const [input, setInput] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [ttsLoadingId, setTtsLoadingId] = useState<string | null>(null);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const recorder = useAudioRecorder(60);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, messages[messages.length - 1]?.content]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const handleSubmit = useCallback(async () => {
    const trimmed = input.trim();
    if (!trimmed || isStreaming || transcribing) return;
    setInput('');
    await onSendMessage(trimmed);
  }, [input, isStreaming, transcribing, onSendMessage]);

  const handleCopy = (id: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1600);
  };

  const stopSpeech = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setSpeakingId(null);
  };

  const handleSpeak = async (id: string, text: string) => {
    setTtsError(null);
    if (speakingId === id) {
      stopSpeech();
      return;
    }
    stopSpeech();
    setTtsLoadingId(id);
    try {
      const res = await fetch('/api/ai/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: 'Kore' }),
      });
      const data = (await res.json()) as { audioBase64?: string; mimeType?: string; error?: string };
      if (!res.ok || !data.audioBase64) {
        setTtsError(data.error || 'Voice playback is unavailable right now.');
        return;
      }
      const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
      audioRef.current = audio;
      audio.onended = () => setSpeakingId(null);
      audio.onerror = () => {
        setSpeakingId(null);
        setTtsError('Could not play generated speech.');
      };
      await audio.play();
      setSpeakingId(id);
    } catch {
      setTtsError('Voice playback failed. Please try again.');
    } finally {
      setTtsLoadingId(null);
    }
  };

  const handleToggleVoiceInput = async () => {
    if (recorder.isRecording) {
      const recorded = await recorder.stopRecording();
      if (!recorded) return;
      setTranscribing(true);
      try {
        const res = await fetch('/api/ai/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audioBase64: recorded.base64, mimeType: recorded.mimeType }),
        });
        const data = (await res.json()) as { text?: string; error?: string };
        if (!res.ok) {
          recorder.setError(data.error || 'Could not transcribe voice input.');
          return;
        }
        if (data.text) {
          setInput((prev) => (prev ? `${prev.trim()} ${data.text}` : data.text || ''));
          textareaRef.current?.focus();
        }
      } catch {
        recorder.setError('Transcription failed. Please try again.');
      } finally {
        setTranscribing(false);
        URL.revokeObjectURL(recorded.previewUrl);
      }
    } else {
      await recorder.startRecording();
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-4 px-4 sm:px-6 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-[#0B0F17]/70 backdrop-blur-md shrink-0">
        <div className="min-w-0">
          <h2 className="text-sm sm:text-base font-semibold font-display text-slate-900 dark:text-white truncate">
            {conversationTitle}
          </h2>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800"
            role="group"
            aria-label="Response mode"
          >
            {MODE_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = modelMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangeMode(opt.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-slate-800 text-indigo-600 dark:text-teal-300 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {messages.length > 0 && onClearConversation && (
            <button
              type="button"
              onClick={onClearConversation}
              aria-label="Clear conversation"
              className="p-2 rounded-xl text-slate-500 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Messages Feed */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-3xl mx-auto">
          {messages.length === 0 ? (
            <div className="pt-8 sm:pt-16 pb-8 animate-fade-in-up">
              <div className="flex flex-col items-center text-center mb-10">
                <div className="w-16 h-16 rounded-2xl overflow-hidden shadow-lg shadow-indigo-500/20 mb-5 bg-[#0B0F17] flex items-center justify-center">
                  <img
                    src={ALFINIX_ICON_URL}
                    alt="ALFINIX AI emblem"
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <h1 className="text-2xl sm:text-4xl font-bold font-display tracking-tight text-slate-900 dark:text-white text-balance">
                  How can ALFINIX AI help today?
                </h1>
                <p className="mt-3 text-sm sm:text-base text-slate-600 dark:text-slate-400 max-w-lg leading-relaxed">
                  Type a message or tap the microphone to speak. Switch to voice playback on any reply whenever you prefer to listen.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {STARTERS.map((starter) => (
                  <button
                    key={starter.title}
                    type="button"
                    onClick={() => onSendMessage(starter.prompt)}
                    className="text-left p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] hover:border-indigo-400/70 dark:hover:border-teal-500/60 transition-colors group cursor-pointer"
                  >
                    <p className="text-sm font-semibold font-display text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-teal-300 transition-colors">
                      {starter.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed">
                      {starter.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6 pb-4">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex gap-3 sm:gap-4 animate-fade-in-up ${isUser ? 'justify-end' : 'justify-start'}`}
                  >
                    {!isUser && (
                      <div className="w-8 h-8 rounded-xl overflow-hidden bg-[#0B0F17] shrink-0 mt-0.5 ring-1 ring-slate-200 dark:ring-slate-800">
                        <img
                          src={ALFINIX_ICON_URL}
                          alt="ALFINIX AI"
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      </div>
                    )}

                    <div className={`min-w-0 ${isUser ? 'max-w-[85%] sm:max-w-[75%]' : 'flex-1 max-w-full'}`}>
                      {isUser ? (
                        <div className="rounded-2xl rounded-br-md px-4 py-3 bg-gradient-to-br from-indigo-600 to-indigo-500 text-white text-[15px] leading-relaxed whitespace-pre-wrap break-words shadow-sm">
                          {msg.content}
                        </div>
                      ) : (
                        <div>
                          {msg.content ? (
                            <MarkdownText content={msg.content} />
                          ) : (
                            <div className="flex items-center gap-2 py-2 text-sm text-slate-500 dark:text-slate-400">
                              <Loader2 className="w-4 h-4 animate-spin text-indigo-500 dark:text-teal-400" />
                              <span>Thinking…</span>
                            </div>
                          )}

                          {msg.content && (
                            <div className="mt-2 flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleCopy(msg.id, msg.content)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/80 transition-colors cursor-pointer"
                              >
                                {copiedId === msg.id ? (
                                  <Check className="w-3.5 h-3.5 text-teal-500" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                {copiedId === msg.id ? 'Copied' : 'Copy'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSpeak(msg.id, msg.content)}
                                disabled={ttsLoadingId === msg.id}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800/80 transition-colors cursor-pointer disabled:opacity-60"
                              >
                                {ttsLoadingId === msg.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : speakingId === msg.id ? (
                                  <VolumeX className="w-3.5 h-3.5 text-teal-500" />
                                ) : (
                                  <Volume2 className="w-3.5 h-3.5" />
                                )}
                                {speakingId === msg.id ? 'Stop' : 'Listen'}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {/* Composer */}
      <div className="px-4 sm:px-6 pt-2 pb-4 sm:pb-5 bg-gradient-to-t from-[#F8FAFC] via-[#F8FAFC] to-transparent dark:from-[#0B0F17] dark:via-[#0B0F17] shrink-0">
        <div className="max-w-3xl mx-auto">
          {(error || recorder.error || ttsError) && (
            <div className="mb-2.5 flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-300">
              <span>{error || recorder.error || ttsError}</span>
              <button
                type="button"
                onClick={() => {
                  onDismissError();
                  recorder.setError(null);
                  setTtsError(null);
                }}
                className="font-medium hover:underline cursor-pointer shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] shadow-sm focus-within:border-indigo-500/70 dark:focus-within:border-teal-400/60 transition-colors p-2.5">
            {recorder.isRecording ? (
              <div className="flex items-center gap-3 px-2 py-1.5">
                <div className="flex items-center gap-0.5 h-7 flex-1" aria-label="Recording voice input">
                  {recorder.levels.map((lvl, idx) => (
                    <span
                      key={idx}
                      className="flex-1 max-w-[6px] rounded-full bg-gradient-to-t from-indigo-500 to-teal-400 transition-transform duration-100 origin-center"
                      style={{ height: `${Math.round(lvl * 28)}px` }}
                    />
                  ))}
                </div>
                <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  {Math.floor(recorder.elapsedSeconds / 60)}:
                  {(recorder.elapsedSeconds % 60).toString().padStart(2, '0')}
                </span>
                <button
                  type="button"
                  onClick={recorder.cancelRecording}
                  className="px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleToggleVoiceInput}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  Transcribe
                </button>
              </div>
            ) : (
              <div className="flex items-end gap-2">
                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSubmit();
                    }
                  }}
                  placeholder={transcribing ? 'Transcribing voice…' : 'Message ALFINIX AI…'}
                  disabled={transcribing}
                  className="flex-1 resize-none bg-transparent px-2.5 py-2 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none max-h-[180px]"
                />

                <button
                  type="button"
                  onClick={handleToggleVoiceInput}
                  disabled={isStreaming || transcribing}
                  aria-label="Voice input"
                  className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-teal-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {transcribing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
                </button>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={onStopStreaming}
                    aria-label="Stop response"
                    className="w-10 h-10 rounded-xl flex items-center justify-center bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                  >
                    <Square className="w-4 h-4 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={!input.trim() || transcribing}
                    aria-label="Send message"
                    className="w-10 h-10 rounded-xl flex items-center justify-center bg-gradient-to-br from-indigo-600 to-teal-500 text-white hover:opacity-95 disabled:opacity-40 transition-opacity cursor-pointer shrink-0"
                  >
                    <ArrowUp className="w-5 h-5" />
                  </button>
                )}
              </div>
            )}
          </div>
          <p className="mt-2 text-center text-[11px] text-slate-500 dark:text-slate-500">
            ALFINIX AI can make mistakes. Verify important details.
          </p>
        </div>
      </div>
    </div>
  );
}
