import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  CheckCircle2,
  Download,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  ShieldCheck,
  Sun,
  Trash2,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { AIChatView } from './components/AIChatView';
import { useAuth } from './components/AuthContext';
import { FounderDashboardView } from './components/FounderDashboardView';
import { InstallAppView } from './components/InstallAppView';
import { TalkToFounderView } from './components/TalkToFounderView';
import { useOnlineStatus, usePWAInstall } from './hooks/usePWAInstall';
import { db, handleFirestoreError, OperationType, sanitizeId } from './lib/firebase';
import { isFounderTrulyOnline, toMillis } from './lib/founderChat';
import {
  ALFINIX_ICON_URL,
  type AiConversation,
  type AppView,
  type ChatMessage,
  type FounderPresence,
  type ModelMode,
} from './types';

const GUEST_STORAGE_KEY = 'alfinix_guest_chats_v1';
const THEME_STORAGE_KEY = 'alfinix_theme_v1';

function createLocalId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function loadGuestChats(): AiConversation[] {
  try {
    const raw = window.localStorage.getItem(GUEST_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 30) : [];
  } catch {
    return [];
  }
}

function saveGuestChats(chats: AiConversation[]): void {
  try {
    window.localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(chats.slice(0, 30)));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const { user, authReady, isFounder, signInWithGoogle, logout, signingIn, authError } = useAuth();
  const pwa = usePWAInstall();
  const isOnline = useOnlineStatus();

  const [view, setView] = useState<AppView>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [modelMode, setModelMode] = useState<ModelMode>('balanced');
  const [isStreaming, setIsStreaming] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [founderPresence, setFounderPresence] = useState<FounderPresence | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const uid = user && user.emailVerified ? sanitizeId(user.uid) : '';

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  // Listen to public Founder online status for subtle nav indicator
  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'presence', 'founder'),
      (snap) => {
        if (!snap.exists()) {
          setFounderPresence(null);
          return;
        }
        const data = snap.data() as Record<string, unknown>;
        setFounderPresence({
          online: Boolean(data.online),
          displayName: typeof data.displayName === 'string' ? data.displayName : 'ALFINIX Founder',
          statusText: typeof data.statusText === 'string' ? data.statusText : undefined,
          updatedAtMs: toMillis(data.updatedAt),
        });
      },
      () => setFounderPresence(null),
    );
    return unsub;
  }, []);

  // Load conversation list (Firestore for signed-in verified users, localStorage for guests)
  useEffect(() => {
    if (!authReady) return;
    if (!uid) {
      const guest = loadGuestChats();
      setConversations(guest);
      if (guest.length > 0 && !activeConvId) {
        setActiveConvId(guest[0].id);
        setMessages(guest[0].messages || []);
      }
      return;
    }

    const q = query(
      collection(db, 'aiConversations'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(30),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list: AiConversation[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            title: typeof data.title === 'string' ? data.title : 'New chat',
            modelMode:
              data.modelMode === 'fast' || data.modelMode === 'deep' ? data.modelMode : 'balanced',
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        });
        setConversations(list);
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'aiConversations');
      },
    );
    return unsub;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, uid]);

  // Load messages when selecting a Firestore conversation
  const selectConversation = useCallback(
    async (convId: string) => {
      abortRef.current?.abort();
      setIsStreaming(false);
      setChatError(null);
      setActiveConvId(convId);
      setView('chat');
      setSidebarOpen(false);

      const local = conversations.find((c) => c.id === convId);
      if (local) setModelMode(local.modelMode);

      if (!uid) {
        setMessages(local?.messages || []);
        return;
      }

      try {
        const q = query(
          collection(db, 'aiConversations', convId, 'messages'),
          orderBy('createdAt', 'asc'),
          limit(100),
        );
        const snap = await getDocs(q);
        const list: ChatMessage[] = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            role: data.role === 'assistant' ? 'assistant' : 'user',
            content: typeof data.content === 'string' ? data.content : '',
            createdAt:
              data.createdAt instanceof Timestamp ? data.createdAt.toMillis() : toMillis(data.createdAt),
          };
        });
        setMessages(list);
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, `aiConversations/${convId}/messages`);
      }
    },
    [conversations, uid],
  );

  const handleNewChat = useCallback(() => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setChatError(null);
    setActiveConvId(null);
    setMessages([]);
    setView('chat');
    setSidebarOpen(false);
  }, []);

  const handleDeleteConversation = useCallback(
    async (convId: string) => {
      if (activeConvId === convId) {
        handleNewChat();
      }
      if (!uid) {
        setConversations((prev) => {
          const next = prev.filter((c) => c.id !== convId);
          saveGuestChats(next);
          return next;
        });
        return;
      }
      try {
        await deleteDoc(doc(db, 'aiConversations', convId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `aiConversations/${convId}`);
      }
    },
    [activeConvId, handleNewChat, uid],
  );

  const handleChangeMode = useCallback(
    (nextMode: ModelMode) => {
      setModelMode(nextMode);
      if (uid && activeConvId) {
        void updateDoc(doc(db, 'aiConversations', activeConvId), {
          modelMode: nextMode,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    },
    [uid, activeConvId],
  );

  const handleSendMessage = useCallback(
    async (text: string) => {
      const cleanText = text.trim().slice(0, 12000);
      if (!cleanText || isStreaming) return;
      setChatError(null);

      let convId = activeConvId;
      const now = Date.now();
      const title = cleanText.slice(0, 64) + (cleanText.length > 64 ? '…' : '');
      const userMsg: ChatMessage = {
        id: createLocalId('um'),
        role: 'user',
        content: cleanText,
        createdAt: now,
      };
      const assistantPlaceholderId = createLocalId('am');
      const assistantPlaceholder: ChatMessage = {
        id: assistantPlaceholderId,
        role: 'assistant',
        content: '',
        createdAt: now + 1,
      };

      const nextHistory = [...messages, userMsg];
      setMessages([...nextHistory, assistantPlaceholder]);
      setIsStreaming(true);

      if (!convId) {
        convId = createLocalId('conv');
        setActiveConvId(convId);
        if (uid) {
          try {
            await setDoc(doc(db, 'aiConversations', convId), {
              ownerId: uid,
              title: title.slice(0, 120),
              modelMode,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.CREATE, `aiConversations/${convId}`);
          }
        }
      }

      if (uid && convId) {
        try {
          await setDoc(doc(db, 'aiConversations', convId, 'messages', userMsg.id), {
            convId,
            ownerId: uid,
            role: 'user',
            content: cleanText,
            createdAt: serverTimestamp(),
          });
          await updateDoc(doc(db, 'aiConversations', convId), {
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `aiConversations/${convId}/messages`);
        }
      }

      const controller = new AbortController();
      abortRef.current = controller;
      let accumulated = '';

      try {
        const res = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: modelMode,
            messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(data.error || 'Could not reach ALFINIX AI.');
        }

        const reader = res.body?.getReader();
        if (!reader) throw new Error('Streaming response unavailable.');
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split('\n\n');
          buffer = events.pop() || '';

          for (const evt of events) {
            const line = evt.trim();
            if (!line.startsWith('data:')) continue;
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            const parsed = JSON.parse(payloadStr) as {
              delta?: string;
              error?: string;
              done?: boolean;
            };
            if (parsed.error) {
              throw new Error(parsed.error);
            }
            if (parsed.delta) {
              accumulated += parsed.delta;
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantPlaceholderId ? { ...m, content: accumulated } : m)),
              );
            }
          }
        }

        const finalContent = accumulated.trim();
        if (finalContent && uid && convId) {
          await setDoc(doc(db, 'aiConversations', convId, 'messages', assistantPlaceholderId), {
            convId,
            ownerId: uid,
            role: 'assistant',
            content: finalContent.slice(0, 12000),
            createdAt: serverTimestamp(),
          });
          await updateDoc(doc(db, 'aiConversations', convId), {
            updatedAt: serverTimestamp(),
          });
        } else if (!uid && convId) {
          const finalMessages = [
            ...nextHistory,
            { ...assistantPlaceholder, content: finalContent || 'No response received.' },
          ];
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === convId);
            const updated: AiConversation[] = exists
              ? prev.map((c) =>
                  c.id === convId
                    ? { ...c, modelMode, updatedAt: Date.now(), messages: finalMessages }
                    : c,
                )
              : [
                  {
                    id: convId!,
                    title,
                    modelMode,
                    createdAt: now,
                    updatedAt: Date.now(),
                    messages: finalMessages,
                  },
                  ...prev,
                ];
            saveGuestChats(updated);
            return updated;
          });
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          if (!accumulated) {
            setMessages((prev) => prev.filter((m) => m.id !== assistantPlaceholderId));
          }
        } else {
          const msg = err instanceof Error ? err.message : 'Unable to generate reply.';
          setChatError(msg);
          setMessages((prev) => prev.filter((m) => m.id !== assistantPlaceholderId));
        }
      } finally {
        setIsStreaming(false);
        abortRef.current = null;
      }
    },
    [activeConvId, isStreaming, messages, modelMode, uid],
  );

  const handleQuickInstallClick = async () => {
    if (pwa.isInstallable && !pwa.isInstalled) {
      const outcome = await pwa.install();
      if (outcome !== 'accepted') {
        setView('install');
      }
    } else {
      setView('install');
    }
    setSidebarOpen(false);
  };

  const activeConversation = conversations.find((c) => c.id === activeConvId);
  const founderOnline = isFounderTrulyOnline(founderPresence);

  return (
    <div className="h-[100dvh] w-full flex overflow-hidden bg-[#F8FAFC] dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-50 w-72 shrink-0 flex flex-col bg-white dark:bg-[#0E1420] border-r border-slate-200 dark:border-slate-800/90 transition-transform duration-200 ease-out ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {/* Brand Row */}
        <div className="flex items-center justify-between px-4 py-4 border-b border-slate-100 dark:border-slate-800/70">
          <button
            type="button"
            onClick={() => {
              setView('chat');
              setSidebarOpen(false);
            }}
            className="flex items-center gap-2.5 cursor-pointer"
          >
            <img
              src={ALFINIX_ICON_URL}
              alt="ALFINIX AI"
              className="w-8 h-8 rounded-xl bg-[#0B0F17] object-cover"
              referrerPolicy="no-referrer"
            />
            <span className="text-[17px] font-bold font-display tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              ALFINIX AI
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation menu"
            className="lg:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* New Chat + Main Feature Links */}
        <div className="p-3 space-y-1.5">
          <button
            type="button"
            onClick={handleNewChat}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-sm font-semibold hover:opacity-90 transition-opacity cursor-pointer"
          >
            <MessageSquarePlus className="w-4 h-4 shrink-0" />
            <span>New chat</span>
          </button>

          <nav className="pt-2 space-y-1" aria-label="Main navigation">
            <button
              type="button"
              onClick={() => {
                setView('chat');
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                view === 'chat'
                  ? 'bg-indigo-500/10 text-indigo-600 dark:bg-teal-500/10 dark:text-teal-300'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <MessageSquare className="w-4 h-4 shrink-0" />
              <span>AI Assistant</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setView('founder');
                setSidebarOpen(false);
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                view === 'founder'
                  ? 'bg-indigo-500/10 text-indigo-600 dark:bg-teal-500/10 dark:text-teal-300'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <UserCheck className="w-4 h-4 shrink-0" />
                <span className="truncate">Talk to Founder</span>
              </span>
              {founderOnline && (
                <span
                  className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0"
                  aria-label="Founder is online"
                >
                  Online
                </span>
              )}
            </button>

            {isFounder && (
              <button
                type="button"
                onClick={() => {
                  setView('dashboard');
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                  view === 'dashboard'
                    ? 'bg-indigo-500/10 text-indigo-600 dark:bg-teal-500/10 dark:text-teal-300'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>Founder Dashboard</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleQuickInstallClick()}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold transition-all cursor-pointer ${
                pwa.isInstalled
                  ? 'bg-teal-500/10 text-teal-700 dark:text-teal-300 border border-teal-500/20'
                  : 'bg-gradient-to-r from-indigo-600/15 to-teal-500/15 text-indigo-700 dark:text-teal-200 border border-indigo-500/25 dark:border-teal-400/25 hover:from-indigo-600/25 hover:to-teal-500/25'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {pwa.isInstalled ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-teal-500" />
                ) : (
                  <Download className="w-4 h-4 shrink-0" />
                )}
                <span className="truncate">
                  {pwa.isStandalone
                    ? 'App Installed'
                    : pwa.isInstalled
                      ? 'Open App'
                      : 'Install ALFINIX AI'}
                </span>
              </span>
            </button>
          </nav>
        </div>

        {/* Recent AI Conversations */}
        <div className="flex-1 overflow-y-auto px-3 py-2 border-t border-slate-100 dark:border-slate-800/70">
          <p className="px-3 py-2 text-xs font-medium text-slate-400 dark:text-slate-500">
            Recent chats
          </p>
          {conversations.length === 0 ? (
            <p className="px-3 py-2 text-xs text-slate-400 dark:text-slate-500">
              Your conversations appear here.
            </p>
          ) : (
            <div className="space-y-0.5">
              {conversations.map((conv) => {
                const active = view === 'chat' && activeConvId === conv.id;
                return (
                  <div
                    key={conv.id}
                    className={`group flex items-center gap-1 rounded-xl px-2.5 py-2 transition-colors ${
                      active
                        ? 'bg-slate-200/70 dark:bg-slate-800 text-slate-900 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => void selectConversation(conv.id)}
                      className="flex-1 text-left text-xs font-medium truncate cursor-pointer py-0.5"
                    >
                      {conv.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteConversation(conv.id)}
                      aria-label={`Delete ${conv.title}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded-lg text-slate-400 hover:text-rose-500 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Bottom Theme & Account Section */}
        <div className="p-3 border-t border-slate-100 dark:border-slate-800/70 space-y-2">
          <div className="flex items-center justify-between px-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">Appearance</span>
            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label="Toggle dark and light theme"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>

          {user ? (
            <div className="flex items-center gap-2.5 px-2 py-2 rounded-xl bg-slate-100/80 dark:bg-[#131A26]">
              <div className="w-8 h-8 rounded-full overflow-hidden bg-gradient-to-br from-indigo-500 to-teal-500 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Account'}
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  (user.displayName || 'U').slice(0, 1).toUpperCase()
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {user.displayName || 'Account'}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {isFounder ? 'Verified Founder' : 'Signed in'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                aria-label="Sign out"
                className="p-1.5 rounded-lg text-slate-500 hover:text-rose-500 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {authError && (
                <p className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-300 leading-relaxed break-words">
                  {authError}
                </p>
              )}
              <button
                type="button"
                onClick={() => void signInWithGoogle()}
                disabled={signingIn}
                className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-60"
              >
                <LogIn className="w-4 h-4" />
                {signingIn ? 'Signing in…' : 'Sign in with Google'}
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Compact Mobile Top Bar (strictly < 15% mobile height) */}
        <header className="lg:hidden h-14 px-3 flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#0B0F17]/90 backdrop-blur-md shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open navigation menu"
            className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>

          <span className="text-base font-bold font-display text-slate-900 dark:text-white truncate">
            {view === 'founder'
              ? 'Talk to Founder'
              : view === 'dashboard'
                ? 'Founder Dashboard'
                : view === 'install'
                  ? 'Install App'
                  : 'ALFINIX AI'}
          </span>

          <button
            type="button"
            onClick={() => void handleQuickInstallClick()}
            aria-label={pwa.isInstalled ? 'App installed' : 'Install ALFINIX AI'}
            className="inline-flex items-center gap-1.5 px-3 h-9 rounded-xl bg-gradient-to-r from-indigo-600 to-teal-500 text-white text-xs font-semibold shrink-0 cursor-pointer whitespace-nowrap"
          >
            {pwa.isInstalled ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
            <span>{pwa.isInstalled ? 'Installed' : 'Install'}</span>
          </button>
        </header>

        {/* Active View */}
        <main className="flex-1 min-h-0">
          {view === 'chat' && (
            <AIChatView
              conversationTitle={activeConversation?.title || 'New chat'}
              messages={messages}
              modelMode={modelMode}
              onChangeMode={handleChangeMode}
              onSendMessage={handleSendMessage}
              onStopStreaming={() => abortRef.current?.abort()}
              onClearConversation={handleNewChat}
              isStreaming={isStreaming}
              error={chatError}
              onDismissError={() => setChatError(null)}
            />
          )}

          {view === 'founder' && (
            <TalkToFounderView
              onOpenDashboard={isFounder ? () => setView('dashboard') : undefined}
            />
          )}

          {view === 'dashboard' && <FounderDashboardView />}

          {view === 'install' && (
            <InstallAppView pwa={pwa} onOpenChat={() => setView('chat')} />
          )}
        </main>
      </div>

      {/* Offline Status Toast */}
      {!isOnline && (
        <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>Offline mode — cached interface active</span>
        </div>
      )}
    </div>
  );
}
