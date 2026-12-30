import { useEffect, useRef, useState } from 'react';
import { Loader2, Pause, Play, VolumeX } from 'lucide-react';
import { useAuth } from './AuthContext';

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function VoiceMessagePlayer({
  audioId,
  duration = 0,
  inverted = false,
}: {
  audioId: string;
  duration?: number;
  inverted?: boolean;
}) {
  const { getIdToken } = useAuth();
  const [loading, setLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [totalDuration, setTotalDuration] = useState(duration);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  const ensureAudioLoaded = async (): Promise<HTMLAudioElement | null> => {
    if (audioRef.current) return audioRef.current;
    setLoading(true);
    setError(null);
    try {
      const token = await getIdToken();
      if (!token) {
        setError('Sign in required to play audio.');
        return null;
      }
      const res = await fetch(`/api/voice-messages/${encodeURIComponent(audioId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setError(res.status === 404 ? 'Voice clip unavailable.' : 'Could not load audio.');
        return null;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      objectUrlRef.current = url;
      const audio = new Audio(url);
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setTotalDuration(audio.duration);
        }
      };
      audio.ontimeupdate = () => {
        setCurrentTime(audio.currentTime);
        if (audio.duration > 0 && Number.isFinite(audio.duration)) {
          setProgress((audio.currentTime / audio.duration) * 100);
        }
      };
      audio.onended = () => {
        setPlaying(false);
        setProgress(0);
        setCurrentTime(0);
      };
      audio.onerror = () => {
        setPlaying(false);
        setError('Playback failed.');
      };
      audioRef.current = audio;
      return audio;
    } catch {
      setError('Could not load voice clip.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const togglePlay = async () => {
    if (playing && audioRef.current) {
      audioRef.current.pause();
      setPlaying(false);
      return;
    }
    const audio = await ensureAudioLoaded();
    if (!audio) return;
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setError('Tap again to play audio.');
    }
  };

  if (error) {
    return (
      <div
        className={`flex items-center gap-2 text-xs py-1 ${
          inverted ? 'text-white/80' : 'text-slate-500 dark:text-slate-400'
        }`}
      >
        <VolumeX className="w-4 h-4 shrink-0" />
        <span>{error}</span>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3 min-w-[200px] sm:min-w-[230px] py-0.5">
      <button
        type="button"
        onClick={togglePlay}
        disabled={loading}
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-transform active:scale-95 cursor-pointer ${
          inverted
            ? 'bg-white/20 hover:bg-white/30 text-white'
            : 'bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-600 dark:bg-teal-400/15 dark:text-teal-300 dark:hover:bg-teal-400/25'
        }`}
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : playing ? (
          <Pause className="w-4 h-4" />
        ) : (
          <Play className="w-4 h-4 ml-0.5" />
        )}
      </button>

      <div className="flex-1 min-w-0">
        <div
          className={`h-1.5 rounded-full overflow-hidden ${
            inverted ? 'bg-white/25' : 'bg-slate-200 dark:bg-slate-700'
          }`}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-150 ${
              inverted ? 'bg-white' : 'bg-indigo-600 dark:bg-teal-400'
            }`}
            style={{ width: `${Math.max(4, progress)}%` }}
          />
        </div>
        <div
          className={`mt-1 flex items-center justify-between text-[11px] tabular-nums ${
            inverted ? 'text-white/80' : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <span>Voice message</span>
          <span>{formatSeconds(playing ? currentTime : totalDuration)}</span>
        </div>
      </div>
    </div>
  );
}
