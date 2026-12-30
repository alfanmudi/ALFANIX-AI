import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
  safeUrl,
  sanitizeId,
  testConnection,
} from '../lib/firebase';
import type { PublicAppConfig } from '../types';

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  isFounder: boolean;
  roleLoading: boolean;
  authError: string | null;
  signingIn: boolean;
  publicConfig: PublicAppConfig;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  getIdToken: () => Promise<string | null>;
}

const DEFAULT_CONFIG: PublicAppConfig = {
  appName: 'ALFINIX AI',
  founderDisplayName: 'ALFINIX Founder',
  whatsappConfigured: false,
  whatsappUrl: null,
  geminiConfigured: true,
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isFounder, setIsFounder] = useState(false);
  const [roleLoading, setRoleLoading] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [publicConfig, setPublicConfig] = useState<PublicAppConfig>(DEFAULT_CONFIG);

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

  const syncUserProfileAndRole = useCallback(async (currentUser: User) => {
    setRoleLoading(true);
    try {
      const token = await currentUser.getIdToken();
      const roleRes = await fetch('/api/auth/role', {
        headers: { Authorization: `Bearer ${token}` },
      });
      let serverFounder = false;
      if (roleRes.ok) {
        const data = (await roleRes.json()) as { isFounder?: boolean };
        serverFounder = Boolean(data.isFounder);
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

      setIsFounder(serverFounder || registryFounder);

      // Sync private profile doc (no role fields ever stored in client-writable profile!)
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
          handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
        }
      }
    } catch (err) {
      console.error('Role sync failed:', err);
      setIsFounder(false);
    } finally {
      setRoleLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        void syncUserProfileAndRole(nextUser);
      } else {
        setIsFounder(false);
        setRoleLoading(false);
      }
    });
    return unsubscribe;
  }, [syncUserProfileAndRole]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError(null);
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Sign-in popup was blocked by your browser. Please allow popups and try again.');
      } else {
        setAuthError('Could not complete Google Sign-In. Please try again.');
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
  }, []);

  const getIdToken = useCallback(async () => {
    if (!auth.currentUser) return null;
    try {
      return await auth.currentUser.getIdToken();
    } catch {
      return null;
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        isFounder,
        roleLoading,
        authError,
        signingIn,
        publicConfig,
        signInWithGoogle,
        logout,
        getIdToken,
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
