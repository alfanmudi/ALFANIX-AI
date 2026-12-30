import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  OperationType,
  safeUrl,
  sanitizeId,
} from './firebase';
import type { FounderMessage, FounderPresence, FounderThread } from '../types';

export const PRESENCE_STALE_MS = 3 * 60 * 1000; // 3 minutes

export function toMillis(value: unknown): number {
  if (value instanceof Timestamp) return value.toMillis();
  if (typeof value === 'number') return value;
  if (value && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  return 0;
}

export function isFounderTrulyOnline(presence: FounderPresence | null): boolean {
  if (!presence || !presence.online) return false;
  if (!presence.updatedAtMs) return false;
  return Date.now() - presence.updatedAtMs < PRESENCE_STALE_MS;
}

export function formatRelativeTime(ms: number): string {
  if (!ms) return 'Offline';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function mapThreadDoc(id: string, data: Record<string, unknown>): FounderThread {
  return {
    id,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : id,
    ownerName: typeof data.ownerName === 'string' ? data.ownerName : 'User',
    ownerPhotoURL: typeof data.ownerPhotoURL === 'string' ? data.ownerPhotoURL : undefined,
    status: data.status === 'resolved' ? 'resolved' : 'open',
    lastMessagePreview: typeof data.lastMessagePreview === 'string' ? data.lastMessagePreview : '',
    lastMessageType: data.lastMessageType === 'voice' ? 'voice' : 'text',
    lastSenderRole: data.lastSenderRole === 'founder' ? 'founder' : 'user',
    unreadByFounder: Boolean(data.unreadByFounder),
    unreadByUser: Boolean(data.unreadByUser),
    createdAtMs: toMillis(data.createdAt),
    updatedAtMs: toMillis(data.updatedAt),
  };
}

export function mapMessageDoc(id: string, data: Record<string, unknown>): FounderMessage {
  return {
    id,
    threadId: typeof data.threadId === 'string' ? data.threadId : '',
    senderId: typeof data.senderId === 'string' ? data.senderId : '',
    senderRole: data.senderRole === 'founder' ? 'founder' : 'user',
    senderName: typeof data.senderName === 'string' ? data.senderName : 'User',
    type: data.type === 'voice' ? 'voice' : 'text',
    text: typeof data.text === 'string' ? data.text : '',
    audioId: typeof data.audioId === 'string' ? data.audioId : undefined,
    audioDuration: typeof data.audioDuration === 'number' ? data.audioDuration : undefined,
    audioMimeType: typeof data.audioMimeType === 'string' ? data.audioMimeType : undefined,
    createdAtMs: toMillis(data.createdAt),
  };
}

function generateMessageId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 12);
  return `msg_${Date.now().toString(36)}_${rand}`;
}

export async function sendFounderTextOrVoice(params: {
  threadId: string;
  senderId: string;
  senderRole: 'user' | 'founder';
  senderName: string;
  ownerNameForThread?: string;
  ownerPhotoURLForThread?: string | null;
  type: 'text' | 'voice';
  text: string;
  audioId?: string;
  audioDuration?: number;
  audioMimeType?: string;
}): Promise<void> {
  const threadId = sanitizeId(params.threadId);
  const senderId = sanitizeId(params.senderId);
  const messageId = generateMessageId();
  const senderName = (params.senderName || (params.senderRole === 'founder' ? 'ALFINIX Founder' : 'User'))
    .trim()
    .slice(0, 80);
  const cleanText = params.text.trim().slice(0, 2000);
  const preview =
    params.type === 'voice'
      ? cleanText
        ? `Voice: ${cleanText}`.slice(0, 160)
        : `Voice message (${Math.max(1, Math.round(params.audioDuration || 0))}s)`
      : cleanText.slice(0, 160);

  const threadRef = doc(db, 'founderThreads', threadId);
  const messageRef = doc(db, 'founderThreads', threadId, 'messages', messageId);

  try {
    const existingSnap = await getDoc(threadRef);
    const batch = writeBatch(db);

    if (!existingSnap.exists()) {
      if (params.senderRole !== 'user') {
        throw new Error('Cannot reply to a non-existent thread.');
      }
      const ownerPhotoURL = safeUrl(params.ownerPhotoURLForThread);
      const threadPayload: Record<string, unknown> = {
        ownerId: threadId,
        ownerName: (params.ownerNameForThread || senderName).trim().slice(0, 80) || 'User',
        status: 'open',
        lastMessagePreview: preview,
        lastMessageType: params.type,
        lastSenderRole: 'user',
        unreadByFounder: true,
        unreadByUser: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (ownerPhotoURL) {
        threadPayload.ownerPhotoURL = ownerPhotoURL;
      }
      batch.set(threadRef, threadPayload);
    } else if (params.senderRole === 'founder') {
      batch.update(threadRef, {
        status: 'open',
        lastMessagePreview: preview,
        lastMessageType: params.type,
        lastSenderRole: 'founder',
        unreadByFounder: false,
        unreadByUser: true,
        updatedAt: serverTimestamp(),
      });
    } else {
      const ownerPhotoURL = safeUrl(params.ownerPhotoURLForThread);
      const updatePayload: Record<string, unknown> = {
        ownerName: (params.ownerNameForThread || senderName).trim().slice(0, 80) || 'User',
        status: 'open',
        lastMessagePreview: preview,
        lastMessageType: params.type,
        lastSenderRole: 'user',
        unreadByFounder: true,
        unreadByUser: false,
        updatedAt: serverTimestamp(),
      };
      if (ownerPhotoURL) {
        updatePayload.ownerPhotoURL = ownerPhotoURL;
      }
      batch.update(threadRef, updatePayload);
    }

    const msgPayload: Record<string, unknown> = {
      threadId,
      senderId,
      senderRole: params.senderRole,
      senderName,
      type: params.type,
      text: params.type === 'text' ? cleanText : cleanText,
      createdAt: serverTimestamp(),
    };
    if (params.type === 'voice') {
      if (!params.audioId) throw new Error('Missing audio reference.');
      msgPayload.audioId = sanitizeId(params.audioId);
      msgPayload.audioDuration = Math.max(0, Math.min(120, Math.round(params.audioDuration || 0)));
      msgPayload.audioMimeType = (params.audioMimeType || 'audio/webm').slice(0, 60);
    }
    batch.set(messageRef, msgPayload);

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `founderThreads/${threadId}/messages`);
  }
}

export async function markThreadRead(threadId: string, viewer: 'user' | 'founder'): Promise<void> {
  const safeId = sanitizeId(threadId);
  const path = `founderThreads/${safeId}`;
  try {
    await updateDoc(doc(db, 'founderThreads', safeId), {
      ...(viewer === 'founder' ? { unreadByFounder: false } : { unreadByUser: false }),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateThreadStatus(
  threadId: string,
  status: 'open' | 'resolved',
): Promise<void> {
  const safeId = sanitizeId(threadId);
  try {
    await updateDoc(doc(db, 'founderThreads', safeId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `founderThreads/${safeId}`);
  }
}

export async function setFounderPresence(params: {
  online: boolean;
  displayName?: string;
  statusText?: string;
}): Promise<void> {
  const payload: Record<string, unknown> = {
    online: params.online,
    displayName: (params.displayName || 'ALFINIX Founder').trim().slice(0, 60) || 'ALFINIX Founder',
    statusText: (params.statusText || (params.online ? 'Available to chat' : 'Currently away'))
      .trim()
      .slice(0, 80),
    updatedAt: serverTimestamp(),
  };
  try {
    await setDoc(doc(db, 'presence', 'founder'), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'presence/founder');
  }
}

export async function uploadPrivateVoiceClip(params: {
  idToken: string;
  threadId: string;
  audioBase64: string;
  mimeType: string;
  duration: number;
}): Promise<{ audioId: string; mimeType: string; duration: number }> {
  const res = await fetch('/api/voice-messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.idToken}`,
    },
    body: JSON.stringify({
      threadId: sanitizeId(params.threadId),
      audioBase64: params.audioBase64,
      mimeType: params.mimeType,
      duration: params.duration,
    }),
  });
  const data = (await res.json()) as {
    audioId?: string;
    mimeType?: string;
    duration?: number;
    error?: string;
  };
  if (!res.ok || !data.audioId) {
    throw new Error(data.error || 'Could not upload voice message.');
  }
  return {
    audioId: data.audioId,
    mimeType: data.mimeType || params.mimeType,
    duration: typeof data.duration === 'number' ? data.duration : params.duration,
  };
}
