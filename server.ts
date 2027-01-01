import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

// Load Firebase project configuration strictly for verifying ID token issuer/audience
const firebaseConfigPath = path.resolve(__dirname, 'firebase-applet-config.json');
let firebaseProjectId = '';
try {
  const raw = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf-8')) as { projectId?: string };
  firebaseProjectId = typeof raw.projectId === 'string' ? raw.projectId : '';
} catch {
  firebaseProjectId = '';
}

const DEFAULT_FOUNDER_EMAIL = 'alfanmudi02@gmail.com';

function normalizeEmail(raw: string): string {
  return raw
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim()
    .toLowerCase();
}

function getFounderEmails(): Set<string> {
  const configured = process.env.FOUNDER_EMAIL || '';
  const list = configured
    .split(',')
    .map(normalizeEmail)
    .filter(Boolean);
  if (list.length === 0) {
    return new Set([DEFAULT_FOUNDER_EMAIL]);
  }
  return new Set(list);
}

function isFounderEmail(email: string): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  return getFounderEmails().has(normalized);
}

// JWKS client for Google Firebase Auth public signing keys (no IAM required)
const firebaseJWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
);

// Dedicated server-side voice storage directory for Talk to Founder voice clips
const VOICE_DIR = path.resolve(__dirname, 'data', 'voice-messages');
fs.mkdirSync(VOICE_DIR, { recursive: true });

// Shared module-scope Gemini clients (never recreated per request)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/aac',
  'audio/x-m4a',
]);
const ALLOWED_TTS_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  isFounder: boolean;
}

interface AuthedRequest extends Request {
  user?: VerifiedUser;
}

interface VoiceMeta {
  audioId: string;
  threadId: string;
  senderUid: string;
  mimeType: string;
  duration: number;
  sizeBytes: number;
  createdAt: number;
}

function normalizeMimeType(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const base = raw.split(';')[0]?.trim().toLowerCase() || '';
  return ALLOWED_AUDIO_MIMES.has(base) ? base : null;
}

function safeResolveInVoiceDir(filename: string): string | null {
  const resolved = path.resolve(VOICE_DIR, filename);
  if (!resolved.startsWith(VOICE_DIR + path.sep)) return null;
  return resolved;
}

function getWhatsAppConfig(): { configured: boolean; url: string | null } {
  const rawNumber = process.env.FOUNDER_WHATSAPP_NUMBER || '';
  const digits = rawNumber.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return { configured: false, url: null };
  }
  const msg = (process.env.FOUNDER_WHATSAPP_MESSAGE || 'Hello ALFINIX AI Founder, I would like to connect.').slice(0, 300);
  return {
    configured: true,
    url: `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`,
  };
}

function extractGeminiError(err: unknown): { status: number; message: string } {
  const anyErr = err as { status?: number; code?: number; message?: string };
  const rawMsg = typeof anyErr?.message === 'string' ? anyErr.message : 'Unable to reach AI service.';
  const status = typeof anyErr?.status === 'number'
    ? anyErr.status
    : typeof anyErr?.code === 'number' && anyErr.code >= 400 && anyErr.code < 600
      ? anyErr.code
      : 500;

  if (status === 403 || rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED')) {
    return { status: 403, message: 'AI service key needs attention. Please check Settings > Secrets.' };
  }
  if (status === 429 || rawMsg.includes('RESOURCE_EXHAUSTED')) {
    return { status: 429, message: 'AI request quota reached. Please try again shortly.' };
  }
  return { status: status >= 400 && status < 600 ? status : 500, message: rawMsg };
}

type AuthVerifyResult =
  | { ok: true; user: VerifiedUser }
  | { ok: false; status: number; error: string; code: 'not_configured' | 'missing_token' | 'invalid_id' | 'invalid_token' };

async function verifyFirebaseToken(req: Request): Promise<AuthVerifyResult> {
  if (!firebaseProjectId) {
    return { ok: false, status: 503, error: 'Authentication backend is not configured.', code: 'not_configured' };
  }
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Sign in required.', code: 'missing_token' };
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    return { ok: false, status: 401, error: 'Missing authentication token.', code: 'missing_token' };
  }
  try {
    const { payload } = await jwtVerify(token, firebaseJWKS, {
      issuer: `https://securetoken.google.com/${firebaseProjectId}`,
      audience: firebaseProjectId,
      algorithms: ['RS256'],
    });
    const claims = payload as JWTPayload & {
      user_id?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    const uid = typeof claims.user_id === 'string' ? claims.user_id : typeof claims.sub === 'string' ? claims.sub : '';
    const email = typeof claims.email === 'string' ? normalizeEmail(claims.email) : '';
    const emailVerified = claims.email_verified === true;
    if (!uid || !ID_PATTERN.test(uid)) {
      return { ok: false, status: 401, error: 'Invalid user identifier.', code: 'invalid_id' };
    }
    return {
      ok: true,
      user: {
        uid,
        email,
        emailVerified,
        name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim().slice(0, 80) : 'User',
        isFounder: emailVerified && isFounderEmail(email),
      },
    };
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired session. Please sign in again.', code: 'invalid_token' };
  }
}

async function requireFirebaseAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const result = await verifyFirebaseToken(req);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  if (!result.user.emailVerified) {
    res.status(403).json({ error: 'A verified email account is required.' });
    return;
  }
  req.user = result.user;
  next();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});
app.use(express.json({ limit: '8mb' }));

// Public safe runtime configuration (never exposes private keys or Founder email)
app.get('/api/config/public', (_req: Request, res: Response) => {
  const whatsapp = getWhatsAppConfig();
  res.json({
    appName: 'ALFINIX AI',
    founderDisplayName: 'ALFINIX Founder',
    whatsappConfigured: whatsapp.configured,
    whatsappUrl: whatsapp.url,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'),
  });
});

// Verify caller's Founder status server-side without revealing the Founder email
app.get('/api/auth/role', async (req: Request, res: Response) => {
  const result = await verifyFirebaseToken(req);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, code: result.code });
    return;
  }
  const { uid, emailVerified, isFounder } = result.user;
  const reason = !emailVerified
    ? 'email_unverified'
    : isFounder
      ? 'verified_founder'
      : 'not_founder';
  res.json({
    uid,
    isFounder,
    emailVerified,
    reason,
  });
});

// Streaming multi-turn AI Chat via Gemini Interactions API (server-side)
app.post('/api/ai/chat', async (req: Request, res: Response) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as {
    messages?: Array<{ role?: string; content?: string }>;
    mode?: string;
  };

  if (!Array.isArray(body?.messages) || body.messages.length === 0) {
    res.status(400).json({ error: 'Messages array is required.' });
    return;
  }

  const sanitized = body.messages
    .slice(-24)
    .filter(
      (m): m is { role: 'user' | 'assistant'; content: string } =>
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0 &&
        m.content.length <= 12000,
    );

  if (sanitized.length === 0 || sanitized[sanitized.length - 1].role !== 'user') {
    res.status(400).json({ error: 'Last message must be a non-empty user message.' });
    return;
  }

  const mode = body.mode === 'fast' || body.mode === 'deep' ? body.mode : 'balanced';
  const thinkingLevel = mode === 'fast' ? 'minimal' : mode === 'deep' ? 'high' : 'medium';

  const systemInstruction = [
    'You are ALFINIX AI, a calm, sharp, helpful, and deeply capable AI assistant.',
    'Write clear, structured responses with concise Markdown headings, lists, and fenced code blocks when helpful.',
    'Be direct, warm, accurate, and honest about uncertainty. Avoid unnecessary filler or robotic phrasing.',
    'If a user asks to speak directly with the human Founder, let them know they can use the "Talk to Founder" section in the navigation menu.',
  ].join(' ');

  const interactionInput =
    sanitized.length === 1
      ? sanitized[0].content
      : sanitized.map((m) => ({
          type: m.role === 'user' ? ('user_input' as const) : ('model_output' as const),
          content: [{ type: 'text' as const, text: m.content }],
        }));

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let closed = false;
  req.on('close', () => {
    closed = true;
  });

  try {
    const stream = await ai.interactions.create({
      model: 'gemini-helium',
      input: interactionInput,
      system_instruction: systemInstruction,
      generation_config: { thinking_level: thinkingLevel },
      stream: true,
      store: false,
    });

    for await (const event of stream) {
      if (closed) break;
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        res.write(`data: ${JSON.stringify({ delta: event.delta.text })}\n\n`);
      }
    }

    if (!closed) {
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
      res.end();
    }
  } catch (err) {
    const { message } = extractGeminiError(err);
    if (!closed) {
      res.write(`data: ${JSON.stringify({ error: message })}\n\n`);
      res.end();
    }
  }
});

// Speech-to-Text transcription via Gemini 3.5 Transcribe (v1beta)
app.post('/api/ai/transcribe', async (req: Request, res: Response) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as { audioBase64?: unknown; mimeType?: unknown };
  const mimeType = normalizeMimeType(body?.mimeType);
  if (!mimeType || typeof body?.audioBase64 !== 'string' || body.audioBase64.length < 10) {
    res.status(400).json({ error: 'Valid audio data and supported MIME type are required.' });
    return;
  }
  const cleanBase64 = body.audioBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const approxBytes = Math.floor((cleanBase64.length * 3) / 4);
  if (approxBytes > 5 * 1024 * 1024) {
    res.status(413).json({ error: 'Audio recording is too large (max 5 MB).' });
    return;
  }

  try {
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: cleanBase64,
          mime_type: mimeType === 'audio/mp3' ? 'audio/mp3' : mimeType,
        },
        {
          type: 'text',
          text: 'Transcribe the spoken words accurately with natural punctuation. Output only the transcript.',
        },
      ],
      store: false,
    });
    res.json({ text: (interaction.output_text || '').trim() });
  } catch (err) {
    const { status, message } = extractGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// Text-to-Speech via Gemini 3.8 Flash Lite TTS (v1beta, returns complete WAV)
app.post('/api/ai/tts', async (req: Request, res: Response) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured in Settings > Secrets.' });
    return;
  }

  const body = req.body as { text?: unknown; voice?: unknown };
  if (typeof body?.text !== 'string' || !body.text.trim()) {
    res.status(400).json({ error: 'Text is required for speech synthesis.' });
    return;
  }
  const cleanText = body.text
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/[#*_`>~]/g, '')
    .trim()
    .slice(0, 1400);
  if (!cleanText) {
    res.status(400).json({ error: 'No speakable text provided.' });
    return;
  }

  const voice = typeof body.voice === 'string' && ALLOWED_TTS_VOICES.has(body.voice) ? body.voice : 'Kore';

  try {
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text: cleanText,
          annotations: [
            {
              type: 'speech_metadata',
              style: 'Warm, clear, articulate AI assistant',
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ language: 'en-US', voice }],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: 'Voice synthesis returned no audio.' });
      return;
    }

    res.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (err) {
    const { status, message } = extractGeminiError(err);
    res.status(status).json({ error: message });
  }
});

// Upload a private voice message for Talk to Founder (strictly authenticated)
app.post('/api/voice-messages', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const body = req.body as {
    threadId?: unknown;
    audioBase64?: unknown;
    mimeType?: unknown;
    duration?: unknown;
  };

  if (typeof body?.threadId !== 'string' || !ID_PATTERN.test(body.threadId)) {
    res.status(400).json({ error: 'Valid threadId is required.' });
    return;
  }
  const threadId = body.threadId;
  if (!user.isFounder && user.uid !== threadId) {
    res.status(403).json({ error: 'You do not have permission to post voice messages to this thread.' });
    return;
  }

  const mimeType = normalizeMimeType(body?.mimeType);
  if (!mimeType || typeof body?.audioBase64 !== 'string' || body.audioBase64.length < 16) {
    res.status(400).json({ error: 'Valid voice recording and MIME type are required.' });
    return;
  }

  const cleanBase64 = body.audioBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length === 0 || buffer.length > 2.5 * 1024 * 1024) {
    res.status(413).json({ error: 'Voice message must be under 2.5 MB.' });
    return;
  }

  const duration =
    typeof body.duration === 'number' && Number.isFinite(body.duration)
      ? Math.max(0, Math.min(120, Math.round(body.duration)))
      : 0;

  const audioId = `vm_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
  const binPath = safeResolveInVoiceDir(`${audioId}.bin`);
  const metaPath = safeResolveInVoiceDir(`${audioId}.json`);
  if (!binPath || !metaPath) {
    res.status(500).json({ error: 'Storage path resolution failed.' });
    return;
  }

  const meta: VoiceMeta = {
    audioId,
    threadId,
    senderUid: user.uid,
    mimeType,
    duration,
    sizeBytes: buffer.length,
    createdAt: Date.now(),
  };

  try {
    fs.writeFileSync(binPath, buffer);
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    res.status(201).json({
      audioId,
      mimeType,
      duration,
      sizeBytes: buffer.length,
    });
  } catch {
    res.status(500).json({ error: 'Could not save voice message.' });
  }
});

// Stream a private voice message to authorized participants (thread owner or verified Founder)
app.get('/api/voice-messages/:audioId', requireFirebaseAuth, (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const audioId = typeof req.params.audioId === 'string' ? req.params.audioId : '';
  if (!ID_PATTERN.test(audioId)) {
    res.status(400).json({ error: 'Invalid voice message ID.' });
    return;
  }

  const binPath = safeResolveInVoiceDir(`${audioId}.bin`);
  const metaPath = safeResolveInVoiceDir(`${audioId}.json`);
  if (!binPath || !metaPath || !fs.existsSync(metaPath) || !fs.existsSync(binPath)) {
    res.status(404).json({ error: 'Voice message not found.' });
    return;
  }

  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as VoiceMeta;
    if (!user.isFounder && user.uid !== meta.threadId) {
      res.status(403).json({ error: 'Forbidden.' });
      return;
    }
    const safeMime = normalizeMimeType(meta.mimeType) || 'audio/webm';
    res.setHeader('Content-Type', safeMime);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Content-Length', String(meta.sizeBytes));
    fs.createReadStream(binPath).pipe(res);
  } catch {
    res.status(500).json({ error: 'Failed to read voice message.' });
  }
});

// Reject unknown API routes with JSON 404
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API route not found.' });
});

async function startServer() {
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ALFINIX AI server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ALFINIX AI server:', err);
  process.exit(1);
});
