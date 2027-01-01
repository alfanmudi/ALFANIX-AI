import { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  ArrowLeft,
  ArrowUp,
  BadgeCheck,
  CheckCircle2,
  Circle,
  Loader2,
  Lock,
  MessageCircle,
  Mic,
  Search,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { useAudioRecorder } from '../hooks/useAudioRecorder';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  formatRelativeTime,
  mapMessageDoc,
  mapThreadDoc,
  markThreadRead,
  sendFounderTextOrVoice,
  setFounderPresence,
  updateThreadStatus,
  uploadPrivateVoiceClip,
} from '../lib/founderChat';
import type { FounderMessage, FounderThread } from '../types';
import { useAuth } from './AuthContext';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';

type ThreadFilter = 'all' | 'open' | 'unread' | 'resolved';

export function FounderDashboardView() {
  const {
    user,
    authReady,
    isFounder,
    roleLoading,
    roleReason,
    roleError,
    authError,
    publicConfig,
    signInWithGoogle,
    logout,
    signingIn,
    getIdToken,
    refreshRole,
  } = useAuth();

  const [threads, setThreads] = useState<FounderThread[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<FounderMessage[]>([]);
  const [filter, setFilter] = useState<ThreadFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [uploadingVoice, setUploadingVoice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [isOnlineMode, setIsOnlineMode] = useState(true);
  const [statusDraft, setStatusDraft] = useState('Available to chat');
  const [updatingPresence, setUpdatingPresence] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const recorder = useAudioRecorder(60);

  // Publish accurate Founder online presence when dashboard opens + heartbeat every 90s
  useEffect(() => {
    if (!authReady || !isFounder) return;

    let active = true;
    const pushPresence = (online: boolean) => {
      if (!active && online) return;
      void setFounderPresence({
        online,
        displayName: publicConfig.founderDisplayName,
        statusText: online ? statusDraft : 'Offline',
      }).catch(() => {});
    };

    pushPresence(isOnlineMode);
    const heartbeatId = isOnlineMode ? window.setInterval(() => pushPresence(true), 90_000) : null;

    const handleBeforeUnload = () => {
      void setFounderPresence({
        online: false,
        displayName: publicConfig.founderDisplayName,
        statusText: 'Offline',
      }).catch(() => {});
    };
    window.addEventListener('pagehide', handleBeforeUnload);

    return () => {
      active = false;
      if (heartbeatId) window.clearInterval(heartbeatId);
      window.removeEventListener('pagehide', handleBeforeUnload);
      void setFounderPresence({
        online: false,
        displayName: publicConfig.founderDisplayName,
        statusText: 'Offline',
      }).catch(() => {});
    };
    // Intentionally exclude statusDraft to avoid writing on every keystroke
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, isFounder, isOnlineMode, publicConfig.founderDisplayName]);

  // Subscribe to all user conversation threads (Founder-only Firestore rule)
  useEffect(() => {
    if (!authReady || !isFounder) {
      setThreads([]);
      return;
    }
    setLoadingThreads(true);
    const path = 'founderThreads';
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(50));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => mapThreadDoc(d.id, d.data() as Record<string, unknown>));
        setThreads(list);
        setLoadingThreads(false);
      },
      (err) => {
        setLoadingThreads(false);
        handleFirestoreError(err, OperationType.LIST, path);
      },
    );
    return unsub;
  }, [authReady, isFounder]);

  // Subscribe to selected thread's messages
  useEffect(() => {
    if (!authReady || !isFounder || !selectedThreadId) {
      setMessages([]);
      return;
    }
    const path = `founderThreads/${selectedThreadId}/messages`;
    const q = query(
      collection(db, 'founderThreads', selectedThreadId, 'messages'),
      orderBy('createdAt', 'asc'),
      limit(100),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setMessages(snap.docs.map((d) => mapMessageDoc(d.id, d.data() as Record<string, unknown>)));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path),
    );
    return unsub;
  }, [authReady, isFounder, selectedThreadId]);

  const selectedThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) || null,
    [threads, selectedThreadId],
  );

  useEffect(() => {
    if (!selectedThread || !selectedThread.unreadByFounder || !isFounder) return;
    void markThreadRead(selectedThread.id, 'founder').catch(() => {});
  }, [selectedThread, isFounder]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return threads.filter((t) => {
      if (filter === 'open' && t.status !== 'open') return false;
      if (filter === 'resolved' && t.status !== 'resolved') return false;
      if (filter === 'unread' && !t.unreadByFounder) return false;
      if (q && !t.ownerName.toLowerCase().includes(q) && !t.lastMessagePreview.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [threads, filter, searchQuery]);

  const handleSavePresence = async (nextOnline: boolean) => {
    setUpdatingPresence(true);
    setError(null);
    try {
      setIsOnlineMode(nextOnline);
      await setFounderPresence({
        online: nextOnline,
        displayName: publicConfig.founderDisplayName,
        statusText: nextOnline ? statusDraft : 'Offline',
      });
    } catch {
      setError('Could not update presence status.');
    } finally {
      setUpdatingPresence(false);
    }
  };

  const handleSendReply = async () => {
    if (!user || !selectedThread || !replyText.trim() || sending) return;
    setError(null);
    setSending(true);
    const text = replyText.trim();
    setReplyText('');
    try {
      await sendFounderTextOrVoice({
        threadId: selectedThread.id,
        senderId: user.uid,
        senderRole: 'founder',
        senderName: publicConfig.founderDisplayName,
        type: 'text',
        text,
      });
    } catch {
      setReplyText(text);
      setError('Reply could not be sent.');
    } finally {
      setSending(false);
    }
  };

  const handleToggleVoiceReply = async () => {
    if (!user || !selectedThread) return;
    setError(null);
    if (recorder.isRecording) {
      const recorded = await recorder.stopRecording();
      if (!recorded) return;
      setUploadingVoice(true);
      try {
        const token = await getIdToken();
        if (!token) throw new Error('Authentication required.');
        const uploaded = await uploadPrivateVoiceClip({
          idToken: token,
          threadId: selectedThread.id,
          audioBase64: recorded.base64,
          mimeType: recorded.mimeType,
          duration: recorded.duration,
        });
        await sendFounderTextOrVoice({
          threadId: selectedThread.id,
          senderId: user.uid,
          senderRole: 'founder',
          senderName: publicConfig.founderDisplayName,
          type: 'voice',
          text: '',
          audioId: uploaded.audioId,
          audioDuration: uploaded.duration,
          audioMimeType: uploaded.mimeType,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not send voice reply.');
      } finally {
        setUploadingVoice(false);
        URL.revokeObjectURL(recorded.previewUrl);
      }
    } else {
      await recorder.startRecording();
    }
  };

  if (!authReady || roleLoading) {
    return (
      <div className="h-full flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-indigo-500 dark:text-teal-400" />
      </div>
    );
  }

  if (!user || !isFounder) {
    const description = !user
      ? 'Sign in with the verified Founder Google account to manage live user conversations and control online presence.'
      : roleReason === 'email_unverified'
        ? `Your signed-in account (${user.email || 'current account'}) does not have a verified email yet. Verify your email address and click Refresh access.`
        : roleReason === 'auth_error' || roleReason === 'network_error'
          ? roleError || 'Could not verify Founder access with the server. Please retry.'
          : `The account ${user.email || 'currently signed in'} is not authorized as the verified ALFINIX AI Founder. All user messages remain strictly private.`;

    const handleSwitchAccount = async () => {
      await logout();
      await signInWithGoogle();
    };

    return (
      <div className="h-full flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-7 text-center animate-fade-in-up">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/10 text-amber-500 flex items-center justify-center mx-auto mb-4">
            <Lock className="w-5 h-5" />
          </div>
          <h1 className="text-xl font-bold font-display text-slate-900 dark:text-white">
            Founder Access Only
          </h1>
          <p className="mt-2.5 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            {description}
          </p>
          {authError && (
            <p className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-left text-xs text-rose-600 dark:text-rose-300 leading-relaxed break-words">
              {authError}
            </p>
          )}
          {!user ? (
            <button
              type="button"
              onClick={() => void signInWithGoogle()}
              disabled={signingIn}
              className="mt-6 w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-sm font-semibold hover:opacity-95 disabled:opacity-60 transition-opacity cursor-pointer"
            >
              {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Sign in with Google
            </button>
          ) : (
            <div className="mt-6 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => void refreshRole()}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-sm font-semibold hover:opacity-95 transition-opacity cursor-pointer"
              >
                Refresh access
              </button>
              <button
                type="button"
                onClick={() => void handleSwitchAccount()}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                Switch Google account
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const unreadCount = threads.filter((t) => t.unreadByFounder).length;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Founder Control Top Bar */}
      <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0B0F17]/80 backdrop-blur-md shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-teal-500 shrink-0" />
            <div>
              <h1 className="text-base font-semibold font-display text-slate-900 dark:text-white leading-tight">
                Founder Dashboard
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {threads.length} threads · {unreadCount} unread
                {publicConfig.whatsappConfigured ? ' · WhatsApp active' : ' · WhatsApp unconfigured'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={statusDraft}
              onChange={(e) => setStatusDraft(e.target.value)}
              onBlur={() => void handleSavePresence(isOnlineMode)}
              maxLength={80}
              placeholder="Status note…"
              aria-label="Founder status message"
              className="w-40 sm:w-48 px-3 py-1.5 rounded-xl text-xs bg-slate-100 dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 focus:outline-none focus:border-teal-500"
            />
            <button
              type="button"
              onClick={() => void handleSavePresence(!isOnlineMode)}
              disabled={updatingPresence}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                isOnlineMode
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                  : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-transparent'
              }`}
            >
              <Circle
                className={`w-2.5 h-2.5 fill-current ${isOnlineMode ? 'text-emerald-500' : 'text-slate-400'}`}
              />
              {isOnlineMode ? 'Online' : 'Offline'}
            </button>
          </div>
        </div>
      </div>

      {/* Split Pane Inbox */}
      <div className="flex-1 flex min-h-0">
        {/* Thread List */}
        <aside
          className={`w-full md:w-80 lg:w-96 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] flex flex-col min-h-0 ${
            selectedThreadId ? 'hidden md:flex' : 'flex'
          }`}
        >
          <div className="p-3 border-b border-slate-200/80 dark:border-slate-800/80 space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search conversations…"
                className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-slate-100 dark:bg-[#131A26] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-[#131A26]">
              {(['all', 'open', 'unread', 'resolved'] as ThreadFilter[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setFilter(tab)}
                  className={`py-1.5 rounded-lg text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                    filter === tab
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
            {loadingThreads ? (
              <div className="p-8 flex justify-center">
                <Loader2 className="w-5 h-5 animate-spin text-indigo-500 dark:text-teal-400" />
              </div>
            ) : filteredThreads.length === 0 ? (
              <div className="p-8 text-center">
                <MessageCircle className="w-6 h-6 text-slate-400 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No conversations</p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  User messages from Talk to Founder will appear here in real time.
                </p>
              </div>
            ) : (
              filteredThreads.map((t) => {
                const active = selectedThreadId === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setSelectedThreadId(t.id)}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer flex items-start gap-3 ${
                      active
                        ? 'bg-indigo-500/10 dark:bg-teal-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-full bg-gradient-to-br from-indigo-500 to-teal-500 text-white text-xs font-semibold flex items-center justify-center shrink-0 overflow-hidden">
                      {t.ownerPhotoURL ? (
                        <img
                          src={t.ownerPhotoURL}
                          alt={t.ownerName}
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        t.ownerName.slice(0, 2).toUpperCase()
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`text-sm truncate ${
                            t.unreadByFounder
                              ? 'font-semibold text-slate-900 dark:text-white'
                              : 'font-medium text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {t.ownerName}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
                          {formatRelativeTime(t.updatedAtMs)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {t.lastSenderRole === 'founder' ? 'You: ' : ''}
                          {t.lastMessagePreview || 'Voice message'}
                        </span>
                        {t.unreadByFounder && (
                          <span className="w-2 h-2 rounded-full bg-teal-500 shrink-0" aria-label="Unread" />
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Conversation Detail Pane */}
        <section
          className={`flex-1 flex flex-col min-h-0 ${
            selectedThreadId ? 'flex' : 'hidden md:flex'
          }`}
        >
          {!selectedThread ? (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-12 h-12 rounded-2xl bg-slate-200/70 dark:bg-slate-800 flex items-center justify-center mb-3">
                <MessageCircle className="w-5 h-5 text-slate-500 dark:text-slate-400" />
              </div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                Select a conversation to reply
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Send verified text or voice replies directly to users.
              </p>
            </div>
          ) : (
            <>
              <div className="px-4 sm:px-6 py-3 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0B0F17]/80 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSelectedThreadId(null)}
                    aria-label="Back to inbox"
                    className="md:hidden p-2 -ml-2 rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold font-display text-slate-900 dark:text-white truncate">
                      {selectedThread.ownerName}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 capitalize">
                      {selectedThread.status}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    void updateThreadStatus(
                      selectedThread.id,
                      selectedThread.status === 'resolved' ? 'open' : 'resolved',
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-teal-500" />
                  {selectedThread.status === 'resolved' ? 'Reopen' : 'Mark resolved'}
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-4">
                {messages.map((msg) => {
                  const isFounderMsg = msg.senderRole === 'founder';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isFounderMsg ? 'items-end' : 'items-start'}`}
                    >
                      <div className="flex items-center gap-1.5 mb-1 px-1 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-medium">
                          {isFounderMsg ? 'You (Founder)' : msg.senderName}
                        </span>
                        {isFounderMsg && <BadgeCheck className="w-3.5 h-3.5 text-teal-500" />}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatRelativeTime(msg.createdAtMs)}</span>
                      </div>
                      <div
                        className={`max-w-[85%] sm:max-w-[70%] rounded-2xl px-4 py-3 text-[15px] leading-relaxed ${
                          isFounderMsg
                            ? 'bg-gradient-to-br from-teal-600 to-indigo-600 text-white rounded-br-md'
                            : 'bg-white dark:bg-[#131A26] border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 rounded-bl-md'
                        }`}
                      >
                        {msg.type === 'voice' && msg.audioId ? (
                          <VoiceMessagePlayer
                            audioId={msg.audioId}
                            duration={msg.audioDuration}
                            inverted={isFounderMsg}
                          />
                        ) : (
                          <p className="whitespace-pre-wrap break-words">{msg.text}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>

              <div className="px-4 sm:px-6 py-3 border-t border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#0B0F17]/80 shrink-0">
                {(error || recorder.error) && (
                  <p className="mb-2 text-xs text-rose-600 dark:text-rose-400">{error || recorder.error}</p>
                )}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131A26] p-2">
                  {recorder.isRecording ? (
                    <div className="flex items-center gap-3 px-2 py-1">
                      <div className="flex items-center gap-0.5 h-7 flex-1">
                        {recorder.levels.map((lvl, idx) => (
                          <span
                            key={idx}
                            className="flex-1 max-w-[6px] rounded-full bg-gradient-to-t from-teal-500 to-indigo-400"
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
                        onClick={() => void handleToggleVoiceReply()}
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
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            void handleSendReply();
                          }
                        }}
                        placeholder={
                          uploadingVoice ? 'Uploading voice reply…' : `Reply to ${selectedThread.ownerName}…`
                        }
                        disabled={sending || uploadingVoice}
                        className="flex-1 bg-transparent px-3 py-2 text-[15px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleToggleVoiceReply()}
                        disabled={sending || uploadingVoice}
                        aria-label="Record voice reply"
                        className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-500 hover:text-teal-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {uploadingVoice ? <Loader2 className="w-5 h-5 animate-spin" /> : <Mic className="w-5 h-5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSendReply()}
                        disabled={!replyText.trim() || sending || uploadingVoice}
                        aria-label="Send reply"
                        className="w-10 h-10 rounded-xl flex items-center justify-center bg-gradient-to-br from-teal-600 to-indigo-600 text-white hover:opacity-95 disabled:opacity-40 cursor-pointer shrink-0"
                      >
                        {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowUp className="w-5 h-5" />}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
