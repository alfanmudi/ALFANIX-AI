export type AppView = 'chat' | 'founder' | 'dashboard' | 'install';

export type ModelMode = 'fast' | 'balanced' | 'deep';

export interface PublicAppConfig {
  appName: string;
  founderDisplayName: string;
  whatsappConfigured: boolean;
  whatsappUrl: string | null;
  geminiConfigured: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface AiConversation {
  id: string;
  title: string;
  modelMode: ModelMode;
  createdAt: number;
  updatedAt: number;
  messages?: ChatMessage[];
}

export interface FounderPresence {
  online: boolean;
  displayName: string;
  statusText?: string;
  updatedAtMs: number;
}

export interface FounderThread {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerPhotoURL?: string;
  status: 'open' | 'resolved';
  lastMessagePreview: string;
  lastMessageType: 'text' | 'voice';
  lastSenderRole: 'user' | 'founder';
  unreadByFounder: boolean;
  unreadByUser: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface FounderMessage {
  id: string;
  threadId: string;
  senderId: string;
  senderRole: 'user' | 'founder';
  senderName: string;
  type: 'text' | 'voice';
  text: string;
  audioId?: string;
  audioDuration?: number;
  audioMimeType?: string;
  createdAtMs: number;
}

export const FOUNDER_PORTRAIT_URL = '/src/assets/images/founder_portrait_1798668065462.jpg';
export const ALFINIX_ICON_URL = '/pwa-192x192.png';
