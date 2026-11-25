"""
Continuous 3s/5s Hinglish Speech-to-Text & Custom Fuzzy Distress Detector Module.
"""

from __future__ import annotations

import argparse
import math
import sys
import tempfile
import time
import wave
from datetime import datetime
from pathlib import Path

import numpy as np
import sounddevice as sd
from faster_whisper import WhisperModel


DEFAULT_KEYWORDS = [
    {"phrase": "mujhe bachao", "alert": "Hinglish distress phrase detected", "threshold": 0.78},
    {"phrase": "madad karo", "alert": "Hinglish help phrase detected", "threshold": 0.78},
    {"phrase": "bachao", "alert": "Hinglish distress call detected", "threshold": 0.80},
    {"phrase": "chhor do", "alert": "Hinglish release phrase detected", "threshold": 0.78},
    {"phrase": "help me", "alert": "English help phrase detected", "threshold": 0.82},
    {"phrase": "I need help", "alert": "English help phrase detected", "threshold": 0.82},
    {"phrase": "let me go", "alert": "Possible request to be released detected", "threshold": 0.82},
]


# =====================================================================
# 1. DEVANAGARI TO HINGLISH TRANSLITERATOR (GUARANTEES ROMAN OUTPUT)
# =====================================================================

_CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    "क़": "q", "ख़": "kh", "ग़": "gh", "ज़": "z", "ड़": "r", "ढ़": "rh", "फ़": "f",
}

_VOWELS = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
    "ऋ": "ri", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
}

_MATRAS = {
    "ा": "a", "ि": "i", "ी": "ee", "ु": "u", "ू": "oo",
    "ृ": "ri", "े": "e", "ै": "ai", "ो": "o", "ौ": "au",
}

_VIRAMA = "्"
_NASALS = {"ं": "n", "ँ": "n", "ः": "h"}


def devanagari_to_hinglish(text: str) -> str:
    """Convert any Devanagari Hindi characters into Romanized Hinglish."""
    out: list[str] = []
    n = len(text)
    i = 0

    while i < n:
        ch = text[i]
        if i + 1 < n and text[i + 1] == "़" and (ch + "़") in _CONSONANTS:
            ch = ch + "़"
            i += 1

        if ch in _CONSONANTS:
            base = _CONSONANTS[ch]
            nxt = text[i + 1] if i + 1 < n else ""
            if nxt == _VIRAMA:
                out.append(base)
                i += 2
            elif nxt in _MATRAS:
                out.append(base + _MATRAS[nxt])
                i += 2
            else:
                is_word_end = (i + 1 >= n) or (not ("\u0900" <= nxt <= "\u097F"))
                out.append(base if is_word_end else base + "a")
                i += 1
        elif ch in _VOWELS:
            out.append(_VOWELS[ch])
            i += 1
        elif ch in _MATRAS:
            out.append(_MATRAS[ch])
            i += 1
        elif ch in _NASALS:
            out.append(_NASALS[ch])
            i += 1
        elif ch == "।":
            out.append(".")
            i += 1
        else:
            out.append(ch)
            i += 1

    return "".join(out)


# =====================================================================
# 2. CUSTOM FUZZY MATCHING ALGORITHM
# =====================================================================

def custom_tokenize(text: str) -> list[str]:
    """Lowercase text and split into alphanumeric word tokens manually."""
    tokens: list[str] = []
    current: list[str] = []

    for ch in text.lower():
        if ch.isalnum():
            current.append(ch)
        elif current:
            tokens.append("".join(current))
            current = []

    if current:
        tokens.append("".join(current))
    return tokens


def custom_levenshtein_distance(s1: str, s2: str) -> int:
    """Compute edit distance between two strings using 2D dynamic programming."""
    m, n = len(s1), len(s2)
    if m == 0:
        return n
    if n == 0:
        return m

    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m + 1):
        dp[i][0] = i
    for j in range(n + 1):
        dp[0][j] = j

    for i in range(1, m + 1):
        for j in range(1, n + 1):
            cost = 0 if s1[i - 1] == s2[j - 1] else 1
            deletion = dp[i - 1][j] + 1
            insertion = dp[i][j - 1] + 1
            substitution = dp[i - 1][j - 1] + cost
            dp[i][j] = min(deletion, insertion, substitution)

    return dp[m][n]


def custom_similarity_score(target: str, candidate: str) -> float:
    """Return normalized similarity between 0.0 and 1.0."""
    if not target and not candidate:
        return 1.0
    max_len = max(len(target), len(candidate))
    if max_len == 0:
        return 1.0
    distance = custom_levenshtein_distance(target, candidate)
    return 1.0 - (distance / max_len)


def custom_fuzzy_match(transcript: str, keywords: list[dict]) -> dict | None:
    """
    Slide variable-length word windows across the transcript and score each
    candidate window against every target distress phrase.
    """
    transcript_tokens = custom_tokenize(transcript)
    if not transcript_tokens:
        return None

    best_match: dict | None = None
    highest_score = 0.0

    for entry in keywords:
        phrase = entry["phrase"]
        threshold = float(entry.get("threshold", 0.78))
        phrase_tokens = custom_tokenize(phrase)
        if not phrase_tokens:
            continue

        target_phrase = " ".join(phrase_tokens)
        min_window = max(1, len(phrase_tokens) - 1)
        max_window = min(len(transcript_tokens), len(phrase_tokens) + 1)

        for window_size in range(min_window, max_window + 1):
            for start in range(len(transcript_tokens) - window_size + 1):
                candidate_phrase = " ".join(transcript_tokens[start : start + window_size])
                score = custom_similarity_score(target_phrase, candidate_phrase)

                if score >= threshold and score > highest_score:
                    highest_score = score
                    best_match = {
                        "phrase": phrase,
                        "matched_text": candidate_phrase,
                        "score": round(score, 3),
                        "alert": entry.get("alert", f"Distress keyword matched: {phrase}"),
                    }

    return best_match


# =====================================================================
# 3. AUDIBLE ALARM BEEPER (CROSS-PLATFORM)
# =====================================================================

def start_beeping(frequency_hz: int = 1000, beep_duration_ms: int = 450, pause_sec: float = 0.25) -> None:
    """Beep continuously until interrupted with Ctrl+C."""
    print("\nDISTRESS MATCH CONFIRMED! Recording stopped. Starting alarm beep (Press Ctrl+C to stop)...")
    try:
        while True:
            if sys.platform == "win32":
                import winsound
                winsound.Beep(frequency_hz, beep_duration_ms)
            else:
                sample_rate = 16000
                t = np.linspace(0, beep_duration_ms / 1000.0, int(sample_rate * (beep_duration_ms / 1000.0)), False)
                tone = (0.5 * np.sin(2 * math.pi * frequency_hz * t)).astype(np.float32)
                sys.stdout.write("\a")
                sys.stdout.flush()
                sd.play(tone, samplerate=sample_rate)
                sd.wait()
            time.sleep(pause_sec)
    except KeyboardInterrupt:
        print("\n[Alarm] Beeping stopped by user.")


# =====================================================================
# 4. SPEECH-TO-TEXT RECORDER & TEMPORARY FILE MANAGER MODULE
# =====================================================================

class VoiceDistressMonitor:
    def __init__(
        self,
        chunk_duration: int = 3,
        sample_rate: int = 16000,
        model_size: str = "base",
        device: str = "cpu",
        keywords: list[dict] | None = None,
    ) -> None:
        if chunk_duration not in (3, 5):
            raise ValueError("chunk_duration must be either 3 or 5 seconds.")

        self.chunk_duration = chunk_duration
        self.sample_rate = sample_rate
        self.model_size = model_size
        self.device = device
        self.keywords = keywords or DEFAULT_KEYWORDS
        self.is_recording = False

        temp_file = tempfile.NamedTemporaryFile(
            mode="w+",
            prefix="voice_transcript_",
            suffix=".txt",
            delete=False,
            encoding="utf-8",
        )
        self.transcript_temp_path = Path(temp_file.name)
        temp_file.close()

        print(f"[Init] Loading Whisper '{model_size}' model on {self.device.upper()}...")
        if self.device == "cuda":
            try:
                self.model = WhisperModel(model_size, device="cuda", compute_type="int8_float16")
            except Exception:
                self._load_cpu_model()
        else:
            self._load_cpu_model()
        print(f"[Init] Whisper ready ({self.device.upper()}).")

    def _load_cpu_model(self) -> None:
        self.device = "cpu"
        self.model = WhisperModel(self.model_size, device="cpu", compute_type="int8")

    def _run_whisper(self, wav_path: Path) -> str:
        segments, _ = self.model.transcribe(
            str(wav_path),
            task="transcribe",
            language="en",
            initial_prompt="Hinglish speech: mujhe bachao, madad karo, bachao, chhor do, help me, I need help, let me go.",
            beam_size=5,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        raw_text = " ".join(seg.text.strip() for seg in segments if seg.text.strip())
        return devanagari_to_hinglish(raw_text)

    def _record_chunk_to_temp_wav(self) -> Path:
        """Record a 3s or 5s audio snippet and write it to a temporary WAV file."""
        num_samples = int(self.chunk_duration * self.sample_rate)
        audio_data = sd.rec(
            num_samples,
            samplerate=self.sample_rate,
            channels=1,
            dtype="int16",
        )
        sd.wait()

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp_wav:
            wav_path = Path(tmp_wav.name)

        with wave.open(str(wav_path), "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(self.sample_rate)
            wf.writeframes(audio_data.tobytes())

        return wav_path

    def _transcribe_audio(self, wav_path: Path) -> str:
        """Convert the recorded WAV file into Hinglish text and delete the temp WAV."""
        try:
            try:
                return self._run_whisper(wav_path)
            except RuntimeError as exc:
                if self.device == "cuda" and ("cublas" in str(exc).lower() or "cudnn" in str(exc).lower()):
                    print("[Warn] CUDA 12 DLLs not found. Switching automatically to CPU...")
                    self._load_cpu_model()
                    return self._run_whisper(wav_path)
                raise
        finally:
            if wav_path.exists():
                wav_path.unlink()

    def _append_to_temp_text_file(self, text: str) -> None:
        """Append transcribed Hinglish text with a timestamp to the local temporary text file."""
        timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with self.transcript_temp_path.open("a", encoding="utf-8") as f:
            f.write(f"[{timestamp}] {text}\n")

    def start(self) -> dict | None:
        """
        Continuously record in 3s or 5s cycles until a fuzzy match is detected.
        Returns the match dictionary when triggered.
        """
        self.is_recording = True
        print(f"\n[Monitor] Temporary transcript file created at: {self.transcript_temp_path}")
        print(f"[Monitor] Listening continuously in {self.chunk_duration}-second chunks (Hinglish mode)...\n")

        try:
            while self.is_recording:
                print(f"[Recording] Capturing {self.chunk_duration}s of speech...")
                wav_path = self._record_chunk_to_temp_wav()

                transcript = self._transcribe_audio(wav_path)
                if not transcript:
                    print("[Transcript] (silence / no speech detected) -> Continuing recording...")
                    continue

                print(f'[Transcript] "{transcript}"')
                self._append_to_temp_text_file(transcript)

                match = custom_fuzzy_match(transcript, self.keywords)
                if match:
                    print(
                        f"[MATCH] Phrase='{match['phrase']}' | "
                        f"Heard='{match['matched_text']}' | "
                        f"Score={match['score'] * 100:.1f}%"
                    )
                    self.is_recording = False
                    start_beeping()
                    return match

                print("[Status] No fuzzy keyword matched -> Continuing recording...\n")
        except KeyboardInterrupt:
            self.is_recording = False
            print("\n[Monitor] Recording stopped manually.")
        return None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="3s/5s Hinglish Speech-to-Text Distress Detector")
    parser.add_argument("--duration", type=int, choices=[3, 5], default=3)
    parser.add_argument("--model", type=str, default="base")
    args = parser.parse_args()

    monitor = VoiceDistressMonitor(chunk_duration=args.duration, model_size=args.model)
    monitor.start()