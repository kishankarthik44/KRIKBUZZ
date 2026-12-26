import { useCallback, useEffect, useRef, useState } from 'react';

interface BrowserSpeechRecognitionEvent {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface BrowserSpeechRecognitionErrorEvent {
  error: string;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

export function getSpeechRecognitionConstructor(
  win: Record<string, unknown> | undefined = typeof window !== 'undefined'
    ? (window as unknown as Record<string, unknown>)
    : undefined,
): SpeechRecognitionCtor | null {
  if (!win) return null;
  const ctor = (win.SpeechRecognition ?? win.webkitSpeechRecognition) as
    | SpeechRecognitionCtor
    | undefined;
  return typeof ctor === 'function' ? ctor : null;
}

export function mapSpeechErrorToMessage(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Enable mic access in your browser settings or type your question below.';
    case 'no-speech':
      return 'No speech detected. Tap the microphone and speak clearly, or type your question.';
    case 'audio-capture':
      return 'No microphone was found on this device. You can type your question instead.';
    case 'network':
      return 'Voice recognition needs an active network connection. Type your question instead.';
    case 'aborted':
      return '';
    default:
      return 'Voice input could not complete. Please try again or type your question.';
  }
}

export function isSpeechSynthesisSupported(
  win: Record<string, unknown> | undefined = typeof window !== 'undefined'
    ? (window as unknown as Record<string, unknown>)
    : undefined,
): boolean {
  return Boolean(win && 'speechSynthesis' in win && typeof win.SpeechSynthesisUtterance === 'function');
}

export interface UseVoiceInputOptions {
  onFinalTranscript: (transcript: string) => void;
}

export interface UseVoiceInputResult {
  isSupported: boolean;
  isSpeechOutputSupported: boolean;
  isListening: boolean;
  interimTranscript: string;
  voiceError: string | null;
  speakAnswers: boolean;
  setSpeakAnswers: (enabled: boolean) => void;
  startListening: () => void;
  stopListening: () => void;
  speakText: (text: string) => void;
  stopSpeaking: () => void;
  clearVoiceError: () => void;
}

export function useVoiceInput(options: UseVoiceInputOptions): UseVoiceInputResult {
  const [isSupported] = useState<boolean>(() => getSpeechRecognitionConstructor() !== null);
  const [isSpeechOutputSupported] = useState<boolean>(() => isSpeechSynthesisSupported());
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakAnswers, setSpeakAnswersState] = useState(false);

  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const onFinalRef = useRef(options.onFinalTranscript);

  useEffect(() => {
    onFinalRef.current = options.onFinalTranscript;
  }, [options.onFinalTranscript]);

  const stopSpeaking = useCallback(() => {
    if (isSpeechSynthesisSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore browser speech synthesis cancellation quirks.
      }
    }
  }, []);

  const speakText = useCallback(
    (text: string) => {
      if (!isSpeechSynthesisSupported() || !text.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new window.SpeechSynthesisUtterance(text);
        utterance.lang = 'en-IN';
        utterance.rate = 1.02;
        window.speechSynthesis.speak(utterance);
      } catch {
        // Gracefully ignore speech synthesis errors.
      }
    },
    [],
  );

  const setSpeakAnswers = useCallback(
    (enabled: boolean) => {
      setSpeakAnswersState(enabled);
      if (!enabled) {
        stopSpeaking();
      }
    },
    [stopSpeaking],
  );

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors.
      }
    }
    setIsListening(false);
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setVoiceError('Voice input is not supported in this browser. Type your question below.');
      return;
    }

    setVoiceError(null);
    setInterimTranscript('');

    try {
      const recognition = new Ctor();
      recognition.lang = 'en-IN';
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.continuous = false;

      recognition.onstart = () => {
        setIsListening(true);
      };

      recognition.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = 0; i < event.results.length; i++) {
          const item = event.results[i];
          const text = item?.[0]?.transcript ?? '';
          if (item?.isFinal) {
            finalText += text;
          } else {
            interim += text;
          }
        }
        setInterimTranscript(interim.trim());
        const cleanedFinal = finalText.trim();
        if (cleanedFinal.length >= 2) {
          setInterimTranscript('');
          onFinalRef.current(cleanedFinal);
        }
      };

      recognition.onerror = (event) => {
        const mapped = mapSpeechErrorToMessage(event.error);
        if (mapped) {
          setVoiceError(mapped);
        }
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
        recognitionRef.current = null;
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch {
      setVoiceError('Could not start microphone capture. Check browser permissions or type below.');
      setIsListening(false);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore cleanup errors.
        }
      }
      stopSpeaking();
    };
  }, [stopSpeaking]);

  return {
    isSupported,
    isSpeechOutputSupported,
    isListening,
    interimTranscript,
    voiceError,
    speakAnswers,
    setSpeakAnswers,
    startListening,
    stopListening,
    speakText,
    stopSpeaking,
    clearVoiceError: () => setVoiceError(null),
  };
}
