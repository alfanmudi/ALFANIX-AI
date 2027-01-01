import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  auth,
  db,
  ensureAuthPersistence,
  googleProvider,
  handleFirestoreError,
  OperationType,
  safeUrl,
  sanitizeId,
  testConnection,
} from '../lib/firebase';
import type { PublicAppConfig } from '../types';

export type RoleReason =
  | 'verified_founder'
  | 'email_unverified'
  | 'not_founder'
  | 'auth_error'
  | 'network_error'
  | null;

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isFounder: boolean;
  roleLoading: boolean;
  roleReason: RoleReason;
  roleError: string | null;
  authError: string | null;
  signingIn: boolean;
  publicConfig: PublicAppConfig;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  getIdToken: (forceRefresh?: boolean) => Promise<string | null>;
  refreshRole: () => Promise<void>;
  clearAuthError: () => void;
}

const DEFAULT_CONFIG: PublicAppConfig = {
  appName: 'ALFINIX AI',
  founderDisplayName: 'ALFINIX Founder',
  whatsappConfigured: false,
  whatsappUrl: null,
  geminiConfigured: true,
};

const AuthContext = createContext<AuthContextValue | null>(null);

function formatFirebaseAuthError(err: unknown): string {
  const anyErr = err as { code?: string; message?: string };
  const code = typeof anyErr?.code === 'string' && anyErr.code ? anyErr.code : 'auth/unknown-error';
  const rawMessage = typeof anyErr?.message === 'string' ? anyErr.message : '';
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';

  if (code === 'auth/unauthorized-domain') {
    return `${code}: ${host} is not an authorized sign-in domain. Add it in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/popup-blocked') {
    return `${code}: Sign-in popup was blocked by your browser. Allow popups for ${host} and try again.`;
  }
  if (code === 'auth/popup-closed-by-user') {
    return `${code}: The Google sign-in window closed before login completed. If it closed automatically right after picking your account, allow popups/cookies for ${host} or verify ${host} is in Firebase Authorized domains.`;
  }
  if (code === 'auth/cancelled-popup-request') {
    return `${code}: A previous sign-in popup was cancelled. Please click Continue with Google once and finish in the opened window.`;
  }
  if (code === 'auth/operation-not-allowed') {
    return `${code}: Google Sign-In is disabled in Firebase Console. Enable Google under Authentication → Sign-in method.`;
  }
  if (code === 'auth/web-storage-unsupported') {
    return `${code}: Browser storage is blocked, which prevents login from persisting. Enable cookies/storage for ${host}.`;
  }
  if (code === 'auth/network-request-failed') {
    return `${code}: Network error while reaching Firebase Authentication. Check your connection and try again.`;
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return `${code}: This email is registered with a different sign-in method.`;
  }
  return rawMessage ? `${code}: ${rawMessage}` : code;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isFounder, setIsFounder] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);
  const [roleReason, setRoleReason] = useState<RoleReason>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicAppConfig>(DEFAULT_CONFIG);

  const lastSyncedUidRef = useRef<string | null>(null);

  useEffect(() => {
    testConnection();
    fetch('/api/config/public')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicAppConfig | null) => {
        if (data && typeof data.appName === 'string') {
          setPublicConfig(data);
        }
      })
      .catch(() => {
        // Keep safe defaults offline
      });
  }, []);

  const syncUserProfileAndRole = useCallback(async (currentUser: User, forceRefresh = false) => {
    setRoleLoading(true);
    setRoleError(null);
    setRoleReason(null);

    try {
      const fetchRoleWithToken = async (token: string) =>
        fetch('/api/auth/role', {
          headers: { Authorization: `Bearer ${token}` },
        });

      let token = await currentUser.getIdToken(forceRefresh);
      let roleRes = await fetchRoleWithToken(token);

      // Retry once with a fresh ID token if the cached token expired/failed verification
      if (roleRes.status === 401 && !forceRefresh) {
        token = await currentUser.getIdToken(true);
        roleRes = await fetchRoleWithToken(token);
      }

      let serverFounder = false;
      let serverReason: RoleReason = null;

      if (roleRes.ok) {
        const data = (await roleRes.json()) as {
          isFounder?: boolean;
          emailVerified?: boolean;
          reason?: RoleReason;
        };
        serverFounder = Boolean(data.isFounder);
        serverReason =
          data.reason ||
          (data.emailVerified === false
            ? 'email_unverified'
            : serverFounder
              ? 'verified_founder'
              : 'not_founder');
      } else {
        const errBody = (await roleRes.json().catch(() => ({}))) as { error?: string };
        serverReason = 'auth_error';
        setRoleError(errBody.error || `Role verification failed (${roleRes.status}).`);
      }

      // Also check console-managed /founders/{uid} doc in case additional Founder UIDs were added
      let registryFounder = false;
      const uid = sanitizeId(currentUser.uid);
      if (uid && currentUser.emailVerified) {
        try {
          const founderSnap = await getDoc(doc(db, 'founders', uid));
          registryFounder = founderSnap.exists();
        } catch {
          registryFounder = false;
        }
      }

      const verifiedFounder = serverFounder || registryFounder;
      setIsFounder(verifiedFounder);
      if (verifiedFounder) {
        setRoleReason('verified_founder');
        setRoleError(null);
      } else if (serverReason) {
        setRoleReason(serverReason);
      }

      // Sync private profile doc independently so a Firestore hiccup never blocks login/Founder state
      if (uid && currentUser.emailVerified && currentUser.email) {
        const profileRef = doc(db, 'users', uid);
        const displayName = (currentUser.displayName || 'ALFINIX User').trim().slice(0, 80) || 'ALFINIX User';
        const email = currentUser.email.trim().slice(0, 120);
        const photoURL = safeUrl(currentUser.photoURL);
        try {
          const snap = await getDoc(profileRef);
          if (!snap.exists()) {
            const payload: Record<string, unknown> = {
              uid,
              displayName,
              email,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            };
            if (photoURL) payload.photoURL = photoURL;
            await setDoc(profileRef, payload);
          } else {
            const existingData = snap.data() as { displayName?: string; photoURL?: string };
            if (existingData.displayName !== displayName || (photoURL && existingData.photoURL !== photoURL)) {
              const updatePayload: Record<string, unknown> = {
                displayName,
                updatedAt: serverTimestamp(),
              };
              if (photoURL) updatePayload.photoURL = photoURL;
              await setDoc(profileRef, updatePayload, { merge: true });
            }
          }
        } catch (err) {
          try {
            handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
          } catch {
            // Already logged with full structured Firestore error context
          }
        }
      }
    } catch (err) {
      console.error('Role sync failed:', err);
      setIsFounder(false);
      setRoleReason('network_error');
      setRoleError('Could not verify account permissions with the server. Please try again.');
    } finally {
      setRoleLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    (async () => {
      await ensureAuthPersistence();
      if (!active) return;

      // Recover any completed redirect auth result (defensive fallback) and surface errors
      try {
        const redirectResult = await getRedirectResult(auth);
        if (redirectResult?.user && active) {
          lastSyncedUidRef.current = redirectResult.user.uid;
          setUser(redirectResult.user);
          setAuthError(null);
          void syncUserProfileAndRole(redirectResult.user, true);
        }
      } catch (err) {
        if (active) {
          console.error('Google redirect sign-in error:', err);
          setAuthError(formatFirebaseAuthError(err));
        }
      }

      if (!active) return;

      unsubscribe = onAuthStateChanged(auth, (nextUser) => {
        if (!active) return;
        setUser(nextUser);
        if (nextUser) {
          setAuthError(null);
          setAuthReady(true);
          if (lastSyncedUidRef.current !== nextUser.uid) {
            lastSyncedUidRef.current = nextUser.uid;
            void syncUserProfileAndRole(nextUser);
          }
        } else {
          lastSyncedUidRef.current = null;
          setIsFounder(false);
          setRoleReason(null);
          setRoleError(null);
          setRoleLoading(false);
          setAuthReady(true);
        }
      });
    })();

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [syncUserProfileAndRole]);

  const refreshRole = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload().catch(() => {});
    lastSyncedUidRef.current = auth.currentUser.uid;
    await syncUserProfileAndRole(auth.currentUser, true);
  }, [syncUserProfileAndRole]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      const persistenceMode = await ensureAuthPersistence();
      const credential = await signInWithPopup(auth, googleProvider);
      if (!credential?.user) {
        setAuthError('auth/no-user: Google Sign-In completed without returning an account.');
        return;
      }
      // Immediately commit authenticated user state (do not wait passively for listener)
      lastSyncedUidRef.current = credential.user.uid;
      setUser(credential.user);
      setAuthReady(true);
      await syncUserProfileAndRole(credential.user, true);

      if (persistenceMode === 'memory') {
        setAuthError('Signed in for this session only (browser blocked persistent storage).');
      }
    } catch (err) {
      console.error('Google Sign-In failed:', err);
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setSigningIn(false);
    }
  }, [syncUserProfileAndRole]);

  const logout = useCallback(async () => {
    setAuthError(null);
    setRoleReason(null);
    setRoleError(null);
    lastSyncedUidRef.current = null;
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async (forceRefresh = false) => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken(forceRefresh);
    } catch {
      return null;
    }
  }, []);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isFounder,
        roleLoading,
        roleReason,
        roleError,
        authError,
        signingIn,
        publicConfig,
        signInWithGoogle,
        logout,
        getIdToken,
        refreshRole,
        clearAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
