import { useEffect, useRef, useState, type ReactElement } from 'react'

interface SpeechRecognitionResultItem {
  readonly transcript: string
}

interface SpeechRecognitionEventLike {
  readonly results: ArrayLike<ArrayLike<SpeechRecognitionResultItem> & { readonly isFinal?: boolean }>
}

interface SpeechRecognitionLike {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: { readonly error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return win.SpeechRecognition ?? win.webkitSpeechRecognition
}

interface VoiceBriefCaptureProps {
  readonly value: string
  readonly onChange: (next: string) => void
  readonly onAnswerQuestion?: (question: string, answer: string) => void
}

export const WELCOMING_QUESTIONS = [
  {
    id: 'building',
    label: 'What are you building?',
    hint: 'Describe your product vision, key capabilities, or problem solved.',
  },
  {
    id: 'audience',
    label: 'Who is it for?',
    hint: 'Your target audience, team, end-users, or customers.',
  },
  {
    id: 'functionality',
    label: 'What should it do?',
    hint: 'The core workflows, primary actions, and expected behavior.',
  },
  {
    id: 'invariants',
    label: 'What must never break?',
    hint: 'Critical safety constraints, data loss prevention, validation rules.',
  },
  {
    id: 'uncertainty',
    label: 'What are you unsure about?',
    hint: 'Tricky edge cases, deployment prerequisites, or untrusted code.',
  },
] as const

export function VoiceBriefCapture({
  value,
  onChange,
  onAnswerQuestion: _onAnswerQuestion,
}: VoiceBriefCaptureProps): ReactElement {
  const [listening, setListening] = useState(false)
  const [speechError, setSpeechError] = useState<string | null>(null)
  const [audioLevel, setAudioLevel] = useState<number>(0)
  const [micPermissionDenied, setMicPermissionDenied] = useState(false)
  const [activeQuestionIndex, setActiveQuestionIndex] = useState(0)

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const audioContextRef = useRef<AudioContext | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const animFrameRef = useRef<number | null>(null)

  const speechSupported = typeof window !== 'undefined' && Boolean(getSpeechRecognitionCtor())

  useEffect(() => {
    return () => {
      stopAllMedia()
    }
  }, [])

  function stopAllMedia(): void {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      void audioContextRef.current.close().catch(() => undefined)
      audioContextRef.current = null
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop()
      }
      mediaStreamRef.current = null
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop()
      } catch {
        // ignore
      }
      recognitionRef.current = null
    }
    setListening(false)
    setAudioLevel(0)
  }

  async function startListening(): Promise<void> {
    setSpeechError(null)
    setMicPermissionDenied(false)

    // 1. Setup real audio analyzer for genuine audio visualization
    try {
      if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        mediaStreamRef.current = stream

        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (AudioCtx) {
          const audioCtx = new AudioCtx()
          audioContextRef.current = audioCtx
          const source = audioCtx.createMediaStreamSource(stream)
          const analyzer = audioCtx.createAnalyser()
          analyzer.fftSize = 64
          source.connect(analyzer)

          const dataArray = new Uint8Array(analyzer.frequencyBinCount)

          const updateVolume = (): void => {
            if (!mediaStreamRef.current) return
            analyzer.getByteFrequencyData(dataArray)
            let sum = 0
            for (let i = 0; i < dataArray.length; i += 1) {
              sum += dataArray[i] ?? 0
            }
            const avg = sum / dataArray.length
            // Normalize volume roughly between 0 and 1
            const normalized = Math.min(1, avg / 80)
            setAudioLevel(normalized)
            animFrameRef.current = requestAnimationFrame(updateVolume)
          }

          animFrameRef.current = requestAnimationFrame(updateVolume)
        }
      }
    } catch (err: unknown) {
      const errName = (err as { name?: string })?.name ?? ''
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setMicPermissionDenied(true)
        setSpeechError('Microphone permission was denied by the OS or user. Type your project story directly below.')
      } else {
        setSpeechError('Microphone hardware is unavailable or blocked in this environment. Direct text fallback is ready.')
      }
    }

    // 2. Setup speech recognition
    const Ctor = getSpeechRecognitionCtor()
    if (!Ctor) {
      if (!speechError) {
        setSpeechError('Web Speech Recognition API is unavailable in this runtime. Speak using an external dictation tool or type below.')
      }
      setListening(true)
      return
    }

    try {
      const rec = new Ctor()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = 'en-US'
      const base = value.trim()

      rec.onresult = (event) => {
        const parts: string[] = []
        for (let i = 0; i < event.results.length; i += 1) {
          const res = event.results[i]
          const alt = res?.[0]
          if (alt?.transcript) {
            parts.push(alt.transcript.trim())
          }
        }
        const spoken = parts.join(' ').trim()
        if (spoken) {
          const newText = base ? `${base} ${spoken}` : spoken
          onChange(newText)
        }
      }

      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed') {
          setMicPermissionDenied(true)
          setSpeechError('Microphone access was denied. You can edit your project story directly below.')
        } else if (ev.error !== 'no-speech') {
          setSpeechError(`Voice capture note (${ev.error}). Editable transcript is active below.`)
        }
        stopAllMedia()
      }

      rec.onend = () => {
        // Finished or stopped
        stopAllMedia()
      }

      recognitionRef.current = rec
      rec.start()
      setListening(true)
    } catch (err) {
      setSpeechError(err instanceof Error ? err.message : String(err))
      stopAllMedia()
    }
  }

  function toggleListening(): void {
    if (listening) {
      stopAllMedia()
    } else {
      void startListening()
    }
  }

  function handleSelectQuestion(index: number): void {
    setActiveQuestionIndex(index)
    const question = WELCOMING_QUESTIONS[index]
    if (question && !value.includes(question.label)) {
      const promptSnippet = `\n\n[${question.label}]\n`
      onChange(value ? `${value}${promptSnippet}` : `[${question.label}]\n`)
    }
  }

  const activeQuestion = WELCOMING_QUESTIONS[activeQuestionIndex] ?? WELCOMING_QUESTIONS[0]

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-2 w-2 rounded-full bg-[#C5F477]" />
            <h2 className="text-base font-semibold text-[#F5F5EF]">
              Voice-First Project Story
            </h2>
          </div>
          <p className="mt-0.5 text-xs text-[#819184]">
            Describe your software vision naturally. Speak or type answers to any of the guide questions.
          </p>
        </div>

        <button
          type="button"
          onClick={toggleListening}
          aria-label={listening ? 'Stop recording voice' : 'Start voice recording'}
          className={`flex items-center gap-2.5 rounded-xl px-5 py-2.5 text-xs font-semibold transition ${
            listening
              ? 'bg-[#EF4444]/20 text-[#FCA5A5] ring-2 ring-[#EF4444]/60'
              : 'bg-[#C5F477] text-[#141613] hover:opacity-90 shadow-sm'
          }`}
        >
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              listening ? 'animate-pulse bg-[#EF4444]' : 'bg-[#141613]'
            }`}
          />
          {listening ? 'Stop Recording' : speechSupported ? 'Speak Your Story' : 'Microphone Mode'}
        </button>
      </div>

      {/* Live Audio Activity Waveform (only when listening and measuring real input) */}
      {listening && (
        <div className="flex flex-col gap-2 rounded-xl border border-[#2A2F27] bg-[#141613] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[#A7ABA1]">
            <span className="flex items-center gap-1.5 font-medium text-[#C5F477]">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[#C5F477] animate-ping" />
              Live Microphone Activity
            </span>
            <span>{Math.round(audioLevel * 100)}% signal</span>
          </div>
          <div className="flex h-8 items-end justify-center gap-1.5 px-2">
            {[0.4, 0.7, 1.0, 0.8, 1.2, 0.9, 0.6, 1.1, 0.7, 0.5, 0.8, 1.0, 0.6, 0.4].map((mult, i) => {
              const heightPercent = Math.max(12, Math.min(100, audioLevel * 100 * mult))
              return (
                <div
                  key={i}
                  className="w-1.5 rounded-full bg-[#C5F477] transition-all duration-75"
                  style={{
                    height: `${heightPercent}%`,
                    opacity: 0.35 + (heightPercent / 100) * 0.65,
                  }}
                />
              )
            })}
          </div>
          <p className="text-center text-[10px] text-[#819184]">
            Speaking naturally into your microphone will populate the transcript below in real time.
          </p>
        </div>
      )}

      {/* Natural Guiding Questions */}
      <div className="flex flex-col gap-2">
        <span className="text-[11px] font-semibold tracking-wider text-[#A7ABA1] uppercase">
          Guiding Questions
        </span>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          {WELCOMING_QUESTIONS.map((q, idx) => {
            const isSelected = activeQuestionIndex === idx
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => handleSelectQuestion(idx)}
                className={`flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition ${
                  isSelected
                    ? 'border-[#C5F477] bg-[#C5F477]/10 text-[#F5F5EF]'
                    : 'border-[#2A2F27] bg-[#141613] text-[#A7ABA1] hover:border-[#3B4236] hover:text-[#F5F5EF]'
                }`}
              >
                <span className="text-xs font-semibold leading-tight">{q.label}</span>
                <span className="text-[10px] text-[#819184] line-clamp-1">{q.hint}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Active Question Hint */}
      {activeQuestion && (
        <div className="flex items-center gap-2 rounded-xl bg-[#141613] px-3.5 py-2 text-xs text-[#A7ABA1] border border-[#242821]">
          <span className="font-semibold text-[#C5F477]">{activeQuestion.label}</span>
          <span className="text-[#819184]">— {activeQuestion.hint}</span>
        </div>
      )}

      {/* Editable Transcript & Fallback Area */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-xs text-[#A7ABA1]">
          <label htmlFor="voice-story-input" className="font-medium text-[#F5F5EF]">
            Project Story & Transcript (Editable)
          </label>
          <span className="text-[11px] text-[#819184]">
            {value.length > 0 ? `${value.length} characters` : 'Microphone or keyboard input'}
          </span>
        </div>
        <textarea
          id="voice-story-input"
          rows={5}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={`Describe your project here...\n\nExample:\n• What are you building: A fast JSON schema validator for TypeScript backend APIs.\n• Who is it for: API developers requiring strict runtime contracts.\n• What must never break: Schema type coercion and zero false-negative validations.\n• What are you unsure about: Unicode regex handling across environments.`}
          className="w-full resize-y rounded-xl border border-[#2A2F27] bg-[#141613] p-3.5 text-xs leading-relaxed text-[#F5F5EF] placeholder:text-[#555E56] focus:border-[#C5F477] focus:outline-none"
        />
      </div>

      {speechError && (
        <div
          role="status"
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
            micPermissionDenied
              ? 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]'
              : 'border-[#F59E0B]/30 bg-[#F59E0B]/10 text-[#FDE68A]'
          }`}
        >
          <span className="mt-0.5 font-bold">ℹ</span>
          <span>{speechError}</span>
        </div>
      )}

      {!speechSupported && (
        <p className="text-[11px] text-[#819184]">
          Note: Chromium voice recognition requires a live network or system speech engine. Text input is always fully supported.
        </p>
      )}
    </div>
  )
}
