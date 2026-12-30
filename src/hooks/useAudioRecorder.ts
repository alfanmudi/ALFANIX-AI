import { useCallback, useEffect, useRef, useState } from 'react';

export interface RecordedAudio {
  blob: Blob;
  base64: string;
  mimeType: string;
  duration: number;
  previewUrl: string;
}

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const candidate of candidates) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export function useAudioRecorder(maxSeconds = 60) {
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array(16).fill(0.15));
  const [error, setError] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const startedAtRef = useRef<number>(0);
  const resolveStopRef = useRef<((audio: RecordedAudio | null) => void) | null>(null);

  const cleanup = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsRecording(false);
    setLevels(new Array(16).fill(0.15));
  }, []);

  const stopRecording = useCallback((): Promise<RecordedAudio | null> => {
    return new Promise((resolve) => {
      const recorder = mediaRecorderRef.current;
      if (!recorder || recorder.state === 'inactive') {
        cleanup();
        resolve(null);
        return;
      }
      resolveStopRef.current = resolve;
      recorder.stop();
    });
  }, [cleanup]);

  const cancelRecording = useCallback(() => {
    resolveStopRef.current = null;
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    chunksRef.current = [];
    setElapsedSeconds(0);
    cleanup();
  }, [cleanup]);

  const startRecording = useCallback(async (): Promise<boolean> => {
    setError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('Microphone recording is not supported in this browser.');
      return false;
    }
    if (typeof MediaRecorder === 'undefined') {
      setError('Audio recording is unavailable on this device.');
      return false;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const mimeType = pickSupportedMimeType();
      const options: MediaRecorderOptions = mimeType
        ? { mimeType, audioBitsPerSecond: 32000 }
        : { audioBitsPerSecond: 32000 };
      const recorder = new MediaRecorder(stream, options);
      mediaRecorderRef.current = recorder;
      chunksRef.current = [];
      startedAtRef.current = Date.now();
      setElapsedSeconds(0);

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        const resolver = resolveStopRef.current;
        resolveStopRef.current = null;
        const duration = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
        const finalMime = (recorder.mimeType || mimeType || 'audio/webm').split(';')[0] || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: finalMime });
        chunksRef.current = [];
        cleanup();

        if (!resolver || blob.size === 0) {
          resolver?.(null);
          return;
        }
        try {
          const base64 = await blobToBase64(blob);
          const previewUrl = URL.createObjectURL(blob);
          resolver({ blob, base64, mimeType: finalMime, duration, previewUrl });
        } catch {
          setError('Could not process audio recording.');
          resolver(null);
        }
      };

      recorder.start(250);
      setIsRecording(true);

      // Live audio waveform visualization
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);

          const draw = () => {
            if (!audioCtxRef.current) return;
            analyser.getByteFrequencyData(data);
            const next = new Array(16).fill(0).map((_, i) => {
              const v = data[i % data.length] || 0;
              return Math.max(0.14, Math.min(1, v / 210));
            });
            setLevels(next);
            rafRef.current = window.requestAnimationFrame(draw);
          };
          draw();
        }
      } catch {
        // Waveform visualization is progressive enhancement
      }

      timerRef.current = window.setInterval(() => {
        const secs = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsedSeconds(secs);
        if (secs >= maxSeconds) {
          recorder.stop();
        }
      }, 250);

      return true;
    } catch {
      cleanup();
      setError('Microphone access was denied. Please allow microphone permissions to record.');
      return false;
    }
  }, [cleanup, maxSeconds]);

  useEffect(() => {
    return () => {
      cancelRecording();
    };
  }, [cancelRecording]);

  return {
    isRecording,
    elapsedSeconds,
    levels,
    error,
    setError,
    startRecording,
    stopRecording,
    cancelRecording,
  };
}
