import { useEffect, useRef, useState } from 'react';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  ArrowUp,
  BadgeCheck,
  ExternalLink,
  Loader2,
  Lock,
  MessageCircle,
  Mic,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import {
  db,
  handleFirestoreError,
  OperationType,
  sanitizeId,
} from '../lib/firebase';
import {
  formatRelativeTime,
  isFounderTrulyOnline,
  mapMessageDoc,
  mapThreadDoc,
  markThreadRead,
  sendFounderTextOrVoice,
  toMillis,
  uploadPrivateVoiceClip,
} from '../lib/founderChat';
import {
  FOUNDER_PORTRAIT_URL,
  type FounderMessage,
  type FounderPresence,
  type FounderThread,
} from '../types';
import { useAuth } from './AuthContext';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

export function TalkToFounderView({
  onOpenDashboard,
}: {
  onOpenDashboard?: () => void;
}) {
  const { user, authReady, isFounder, publicConfig, signInWithGoogle, signingIn, authError, getIdToken } =
    useAuth();

  const [presence, setPresence] = useState<FounderPresence | null>(null);
  const [thread, setThread] = useState<FounderThread | null>(null);
  const [messages, setMessages] = useState<FounderMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [tick, setTick] = useState(0);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const recorder = useAudioRecorder(60);

  // Re-evaluate staleness of Founder online status every 30s (no polling DB!)
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Subscribe to public non-PII Founder presence
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'presence', 'founder'),
      (snap) => {
        if (!snap.exists()) {
          setPresence(null);
          return;
        }
        const data = snap.data() as Record<string, unknown>;
        setPresence({
          online: Boolean(data.online),
          displayName: typeof data.displayName === 'string' ? data.displayName : 'ALFINIX Founder',
          statusText: typeof data.statusText === 'string' ? data.statusText : undefined,
          updatedAtMs: toMillis(data.updatedAt),
        });
      },
      () => {
        setPresence(null);
      },
    );
    return unsub;
  }, []);

  // Subscribe to current user's private deterministic thread (threadId == uid)
  const uid = user ? sanitizeId(user.uid) : '';
  useEffect(() => {
    if (!authReady || !uid || !user?.emailVerified) {
      setThread(null);
      setMessages([]);
      return;
    }

    const threadPath = `founderThreads/${uid}`;
    const unsubThread = onSnapshot(
      doc(db, 'founderThreads', uid),
      (snap) => {
        if (!snap.exists()) {
          setThread(null);
          return;
        }
        const mapped = mapThreadDoc(snap.id, snap.data() as Record<string, unknown>);
        setThread(mapped);
      },
      (err) => handleFirestoreError(err, OperationType.GET, threadPath),
    );

    setLoadingMessages(true);
    const messagesPath = `founderThreads/${uid}/messages`;
    const q = query(
      collection(db, 'founderThreads', uid, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(100),
    );
    const unsubMsgs = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => mapMessageDoc(d.id, d.data() as Record<string, unknown>));
        setMessages(list);
        setLoadingMessages(false);
      },
      (err) => {
        setLoadingMessages(false);
        handleFirestoreError(err, OperationType.LIST, messagesPath);
      },
    );

    return () => {
      unsubThread();
      unsubMsgs();
    };
  }, [authReady, uid, user?.emailVerified]);

  // Clear unread flag when user opens thread with unread Founder replies
  useEffect(() => {
    if (!uid || !thread?.unreadByUser || isFounder) return;
    void markThreadRead(uid, 'user').catch(() => {});
  }, [uid, thread?.unreadByUser, isFounder]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  void tick;
  const founderOnline = isFounderTrulyOnline(presence);

  const handleSendText = async () => {
    if (!user || !input.trim() || sending) return;
    setChatError(null);
    setSending(true);
    const text = input.trim();
    setInput('');
    try {
      await sendFounderTextOrVoice({
        threadId: user.uid,
        senderId: user.uid,
        senderRole: 'user',
        senderName: user.displayName || 'ALFINIX User',
        ownerNameForThread: user.displayName || 'ALFINIX User',
        ownerPhotoURLForThread: user.photoURL,
        type: 'text',
        text,
      });
    } catch {
      setInput(text);
      setChatError('Could not send your message. Please check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  const handleToggleVoice = async () => {
    if (!user) return;
    setChatError(null);
    if (recorder.isRecording) {
      const recorded = await recorder.stopRecording();
      if (!recorded) return;
      setUploadingVoice(true);
      try {
        const token = await getIdToken();
        if (!token) throw new Error('Sign in required.');
        const uploaded = await uploadPrivateVoiceClip({
          idToken: token,
          threadId: user.uid,
          audioBase64: recorded.base64,
          mimeType: recorded.mimeType,
          duration: recorded.duration,
        });
        await sendFounderTextOrVoice({
          threadId: user.uid,
          senderId: user.uid,
          senderRole: 'user',
          senderName: user.displayName || 'ALFINIX User',
          ownerNameForThread: user.displayName || 'ALFINIX User',
          ownerPhotoURLForThread: user.photoURL,
          type: 'voice',
          text: '',
          audioId: uploaded.audioId,
          audioDuration: uploaded.duration,
          audioMimeType: uploaded.mimeType,
        });
      } catch (err) {
        setChatError(err instanceof Error ? err.message : 'Failed to send voice message.');
      } finally {
        setUploadingVoice(false);
        URL.revokeObjectURL(recorded.previewUrl);
      }
    } else {
      await recorder.startRecording();
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header Bar */}
      <div className="px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0B0F17]/80 backdrop-blur-md shrink-0">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="relative w-11 h-11 rounded-full overflow-hidden bg-slate-800 shrink-0 ring-1 ring-slate-200 dark:ring-slate-700">
              {!avatarFailed ? (
                <img
                  src={FOUNDER_PORTRAIT_URL}
                  alt="Verified ALFINIX AI Founder"
                  onError={() => setAvatarFailed(true)}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-indigo-600 to-teal-500 text-white font-semibold font-display">
                  AF
                </div>
              )}
              <span
                aria-label={founderOnline ? 'Founder is online' : 'Founder is offline'}
                className={`absolute bottom-0 right-0 w-3 h-3 rounded-full ring-2 ring-white dark:ring-[#0B0F17] ${
                  founderOnline ? 'bg-emerald-500' : 'bg-slate-400'
                }`}
              />
            </div>

            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-base font-semibold font-display text-slate-900 dark:text-white truncate">
                  {presence?.displayName || publicConfig.founderDisplayName}
                </h1>
                <BadgeCheck className="w-4 h-4 text-teal-500 shrink-0" aria-label="Verified Founder" />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 truncate">
                <span className={founderOnline ? 'text-emerald-600 dark:text-emerald-400 font-medium' : ''}>
                  {founderOnline ? 'Online now' : 'Offline'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {founderOnline
                    ? presence?.statusText || 'Replying live'
                    : presence?.updatedAtMs
                      ? `Last seen ${formatRelativeTime(presence.updatedAtMs)}`
                      : 'Messages delivered directly'}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isFounder && onOpenDashboard && (
              <button
                type="button"
                onClick={onOpenDashboard}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-teal-400/10 dark:text-teal-300 text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4" />
                Open Founder Inbox
              </button>
            )}

            {publicConfig.whatsappConfigured && publicConfig.whatsappUrl && (
              <a
                href={publicConfig.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
              >
                <MessageCircle className="w-4 h-4" />
                WhatsApp
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Main Content */}
      {!authReady ? (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-6 h-6 animate-spin text-indigo-500 dark:text-teal-400" />
        </div>
      ) : !user ? (
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-12 flex items-center justify-center">
          <div className="max-w-md w-full rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-7 text-center animate-fade-in-up">
            <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 text-indigo-600 dark:bg-teal-400/10 dark:text-teal-300 flex items-center justify-center mx-auto mb-4">
              <Lock className="w-5 h-5" />
            </div>
            <h2 className="text-xl font-bold font-display text-slate-900 dark:text-white">
              Sign in to Talk to Founder
            </h2>
            <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Your messages and voice notes are stored in a private one-to-one thread accessible only to you and the verified ALFINIX AI Founder.
            </p>

            {authError && (
              <p className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-left text-xs text-rose-600 dark:text-rose-300 leading-relaxed break-words">
                {authError}
              </p>
            )}

            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="mt-6 w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-sm font-semibold hover:opacity-95 disabled:opacity-60 transition-opacity cursor-pointer"
            >
              {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Continue with Google
            </button>

            {!publicConfig.whatsappConfigured && (
              <p className="mt-5 text-[11px] text-slate-500 dark:text-slate-500 leading-relaxed">
                Optional WhatsApp contact button activates automatically when <span className="font-mono">FOUNDER_WHATSAPP_NUMBER</span> is configured in Settings &gt; Secrets.
              </p>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
            <div className="max-w-4xl mx-auto space-y-4">
              {/* Verification Notice */}
              <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-slate-100/80 dark:bg-[#131A26] border border-slate-200/80 dark:border-slate-800/80 text-xs text-slate-600 dark:text-slate-400">
                <div className="flex items-center gap-2 min-w-0">
                  <ShieldCheck className="w-4 h-4 text-teal-500 shrink-0" />
                  <span className="truncate">
                    Private direct channel · Founder replies are verified via server-checked identity
                  </span>
                </div>
                {thread?.status === 'resolved' && (
                  <span className="text-slate-500 dark:text-slate-400 shrink-0">Resolved</span>
                )}
              </div>

              {loadingMessages ? (
                <div className="py-12 flex items-center justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-indigo-500 dark:text-teal-400" />
                </div>
              ) : messages.length === 0 ? (
                <div className="py-14 text-center">
                  <h3 className="text-base font-semibold font-display text-slate-900 dark:text-white">
                    Start a conversation with the Founder
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                    Send a text message or record a voice note about product feedback, partnerships, or custom features. You will receive replies right here in real time.
                  </p>
                  {!publicConfig.whatsappConfigured && (
                    <p className="mt-4 text-xs text-slate-400 dark:text-slate-500">
                      Optional WhatsApp button is unconfigured (<span className="font-mono">FOUNDER_WHATSAPP_NUMBER</span>).
                    </p>
                  )}
                </div>
              ) : (
                messages.map((msg) => {
                  const isMine = msg.senderRole === 'user';
                  const isVerifiedFounderMsg = msg.senderRole === 'founder';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col animate-fade-in-up ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-medium">
                          {isVerifiedFounderMsg ? 'ALFINIX Founder' : 'You'}
                        </span>
                        {isVerifiedFounderMsg && <BadgeCheck className="w-3.5 h-3.5 text-teal-500" />}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {msg.createdAtMs ? formatRelativeTime(msg.createdAtMs) : 'Sending…'}
                        </span>
                      </div>

                      <div
                        className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed ${
                          isMine
                            ? 'bg-gradient-to-br from-indigo-600 to-indigo-500 text-white rounded-br-md'
                            : 'bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-md'
                        }`}
                      >
                        {msg.type === 'voice' && msg.audioId ? (
                          <VoiceMessagePlayer
                            audioId={msg.audioId}
                            duration={msg.audioDuration}
                            inverted={isMine}
                          />
                        ) : (
                          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          {/* Live Composer */}
          <div className="px-4 sm:px-6 pt-2 pb-4 sm:pb-5 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-[#0B0F17]/80 backdrop-blur-md shrink-0">
            <div className="max-w-4xl mx-auto">
              {(chatError || recorder.error) && (
                <div className="mb-2.5 flex items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-300">
                  <span>{chatError || recorder.error}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setChatError(null);
                      recorder.setError(null);
                    }}
                    className="font-medium hover:underline cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-2">
                {recorder.isRecording ? (
                  <div className="flex items-center gap-3 px-2 py-1">
                    <div className="flex items-center gap-0.5 h-7 flex-1" aria-label="Recording voice message">
                      {recorder.levels.map((lvl, idx) => (
                        <span
                          key={idx}
                          className="flex-1 max-w-[6px] rounded-full bg-gradient-to-t from-indigo-500 to-teal-400 transition-transform duration-100"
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
                      onClick={() => void handleToggleVoice()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      <Square className="w-3.5 h-3.5 fill-current" />
                      Send Voice
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSendText();
                        }
                      }}
                      placeholder={
                        uploadingVoice ? 'Uploading voice message…' : 'Write a message to the Founder…'
                      }
                      disabled={sending || uploadingVoice}
                      className="flex-1 bg-transparent px-3 py-2 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleToggleVoice()}
                      disabled={sending || uploadingVoice}
                      aria-label="Record voice message"
                      className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-500 hover:text-indigo-600 dark:text-slate-400 dark:hover:text-teal-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      {uploadingVoice ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSendText()}
                      disabled={!input.trim() || sending || uploadingVoice}
                      aria-label="Send message to Founder"
                      className="w-10 h-10 rounded-xl flex items-center justify-center bg-gradient-to-br from-indigo-600 to-teal-500 text-white hover:opacity-95 disabled:opacity-40 transition-opacity cursor-pointer shrink-0"
                    >
                      {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUp className="w-5 h-5" />}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
