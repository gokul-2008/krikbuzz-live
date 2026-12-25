import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results?: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

type WindowWithSpeech = Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as WindowWithSpeech;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.speechSynthesis?.speak === 'function' &&
    typeof window.speechSynthesis?.cancel === 'function' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

function mapRecognitionError(code: string | undefined): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission denied. You can still type your question below.';
    case 'no-speech':
      return 'No speech detected. Please try again or type your question.';
    case 'audio-capture':
      return 'No microphone was found on this device. Please type your question.';
    case 'network':
      return 'Voice recognition network error. Please try again or type your question.';
    default:
      return 'Voice input could not be completed. Please type your question.';
  }
}

const QUESTION_STARTER_PATTERN =
  /^(who|what|when|where|why|how|which|whose|whom|is|are|was|were|do|does|did|can|could|will|would|should|has|have|had)\b/i;

export function formatVoiceTranscript(rawTranscript: string): string {
  const trimmed = rawTranscript.trim();
  if (!trimmed) {
    return '';
  }
  if (/[.?!]$/.test(trimmed)) {
    return trimmed;
  }
  return QUESTION_STARTER_PATTERN.test(trimmed) ? `${trimmed}?` : trimmed;
}

export interface UseSpeechControlsOptions {
  onTranscript: (transcript: string) => void;
}

export interface UseSpeechControlsResult {
  recognitionSupported: boolean;
  synthesisSupported: boolean;
  isListening: boolean;
  voiceError: string | null;
  speakingItemId: number | null;
  startListening: () => void;
  stopListening: () => void;
  abortListening: () => void;
  clearVoiceError: () => void;
  speakText: (text: string, itemId: number) => void;
  stopSpeaking: () => void;
}

export function useSpeechControls({
  onTranscript,
}: UseSpeechControlsOptions): UseSpeechControlsResult {
  const recognitionSupported = getSpeechRecognitionConstructor() !== null;
  const synthesisSupported = isSpeechSynthesisSupported();

  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingItemId, setSpeakingItemId] = useState<number | null>(null);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const unmountedRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  const cleanupRecognition = useCallback((mode: 'stop' | 'abort') => {
    const rec = recognitionRef.current;
    if (!rec) {
      return;
    }
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    recognitionRef.current = null;
    try {
      if (mode === 'abort') {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // Ignore already-stopped recognition errors
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel failures
      }
    }
    if (!unmountedRef.current) {
      setSpeakingItemId(null);
    }
  }, []);

  const stopListening = useCallback(() => {
    cleanupRecognition('stop');
    if (!unmountedRef.current) {
      setIsListening(false);
    }
  }, [cleanupRecognition]);

  const abortListening = useCallback(() => {
    cleanupRecognition('abort');
    if (!unmountedRef.current) {
      setIsListening(false);
    }
  }, [cleanupRecognition]);

  const clearVoiceError = useCallback(() => {
    setVoiceError(null);
  }, []);

  const startListening = useCallback(() => {
    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) {
      setVoiceError('Voice input is not supported in this browser.');
      return;
    }

    cleanupRecognition('abort');
    setVoiceError(null);

    try {
      const recognition = new RecognitionCtor();
      recognition.lang = 'en-IN';
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onresult = (event) => {
        if (unmountedRef.current || recognitionRef.current !== recognition) {
          return;
        }
        const results = event.results;
        if (!results || results.length === 0) {
          return;
        }
        const lastResult = results[results.length - 1];
        if (!lastResult || lastResult.isFinal === false) {
          return;
        }
        const transcript = formatVoiceTranscript(lastResult[0]?.transcript ?? '');
        if (transcript.length > 0) {
          onTranscriptRef.current(transcript);
        }
      };

      recognition.onerror = (event) => {
        if (unmountedRef.current || recognitionRef.current !== recognition) {
          return;
        }
        if (event.error !== 'aborted') {
          setVoiceError(mapRecognitionError(event.error));
        }
        cleanupRecognition('abort');
        setIsListening(false);
      };

      recognition.onend = () => {
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }
        if (!unmountedRef.current) {
          setIsListening(false);
        }
      };

      recognitionRef.current = recognition;
      setIsListening(true);
      recognition.start();
    } catch {
      cleanupRecognition('abort');
      setIsListening(false);
      setVoiceError('Unable to access microphone. Please type your question.');
    }
  }, [cleanupRecognition]);

  const speakText = useCallback((text: string, itemId: number) => {
    if (!isSpeechSynthesisSupported()) {
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-IN';
      utterance.onend = () => {
        if (!unmountedRef.current) {
          setSpeakingItemId((prev) => (prev === itemId ? null : prev));
        }
      };
      utterance.onerror = () => {
        if (!unmountedRef.current) {
          setSpeakingItemId((prev) => (prev === itemId ? null : prev));
        }
      };
      setSpeakingItemId(itemId);
      window.speechSynthesis.speak(utterance);
    } catch {
      if (!unmountedRef.current) {
        setSpeakingItemId(null);
      }
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cleanupRecognition('abort');
      if (isSpeechSynthesisSupported()) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore unmount cancel failures
        }
      }
    };
  }, [cleanupRecognition]);

  return {
    recognitionSupported,
    synthesisSupported,
    isListening,
    voiceError,
    speakingItemId,
    startListening,
    stopListening,
    abortListening,
    clearVoiceError,
    speakText,
    stopSpeaking,
  };
}
