# Hinglish Voice Distress Monitor (Offline SOS Detector)

A 100% offline, real-time voice-activated distress detection system built in Python. It continuously listens through your local microphone in 3-second or 5-second intervals, transcribes Hindi, English, and Hinglish speech locally using **faster-whisper**, converts any Devanagari script into Romanized Hinglish, and triggers an audible alarm when a distress phrase matches via a custom **Levenshtein distance** fuzzy matcher.

---

## How It Works

Each recording cycle runs through six sequential stages locally on your machine:

1. **Audio Capture (`sounddevice`):** Records a 3-second or 5-second mono audio chunk at `16,000 Hz` (`int16`) from your default hardware microphone and writes it to a temporary `.wav` file.
2. **Voice Activity Detection (`Silero VAD`):** Filters out silent or non-speech segments before transcription to prevent false alarms and unnecessary CPU load.
3. **Local Speech-to-Text (`faster-whisper`):** Runs your quantized (`INT8` CTranslate2) Whisper model locally on CPU (with automatic GPU `CUDA` fallback) and deletes the temporary `.wav` file immediately afterward.
4. **Script Normalization (`devanagari_to_hinglish`):** Converts any Hindi Devanagari output (e.g., `"मुझे बचाओ"`) into standardized Romanized Hinglish (`"mujhe bachao"`).
5. **Sliding-Window Fuzzy Matching (`custom_fuzzy_match`):** Splits the transcript into word tokens, slides variable-length windows (`target_length ± 1`) across the text, and computes normalized 2D dynamic programming Levenshtein similarity scores against `keywords.json`.
6. **Alarm & Logging (`start_beeping`):** Logs every non-empty transcript with a timestamp to a temporary `.txt` file. When a window meets or exceeds a keyword's similarity threshold, recording stops, a continuous alarm beep sounds (`winsound` on Windows, sine-wave tone on Linux/macOS), and `trigger_emergency_action()` executes.

---

## Project Structure

```text
Learning/
├── run_sos.py                  # Main entry point; loads keywords, runs monitor, triggers emergency action
├── voice_distress_module.py    # Core engine (recording, Whisper ASR, transliterator, fuzzy matcher, alarm)
├── keywords.json               # Configurable distress phrases, alert messages, and similarity thresholds
├── model.bin                   # Quantized CTranslate2 (INT8) fine-tuned Whisper model weights
├── config.json                 # Model architecture configuration
├── tokenizer.json              # Whisper vocabulary tokenizer
├── preprocessor_config.json    # Audio feature extractor settings (16 kHz log-Mel spectrogram)
└── vocabulary.json             # Token-to-ID mapping
```

---

## Setup & Installation

### 1. Prerequisites
* Python 3.10 or higher
* A working internal or external microphone

### 2. Create a Virtual Environment & Install Dependencies
Open a terminal inside the project folder and run:

```powershell
python -m venv .venv
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\.venv\Scripts\Activate.ps1
pip install faster-whisper sounddevice numpy
```

---

## Configuration (`keywords.json`)

Customize the distress phrases you want the system to detect in `keywords.json`. Each entry defines the target phrase, the alert message printed on detection, and the minimum fuzzy match score (`0.0` to `1.0`) required to trigger the alarm:

```json
{
  "keywords": [
    { "phrase": "mujhe bachao", "alert": "Hinglish distress phrase detected", "threshold": 0.78 },
    { "phrase": "madad karo", "alert": "Hinglish help phrase detected", "threshold": 0.78 },
    { "phrase": "bachao", "alert": "Hinglish distress call detected", "threshold": 0.80 },
    { "phrase": "chhor do", "alert": "Hinglish release phrase detected", "threshold": 0.78 },
    { "phrase": "help me", "alert": "English help phrase detected", "threshold": 0.82 },
    { "phrase": "I need help", "alert": "English help phrase detected", "threshold": 0.82 },
    { "phrase": "let me go", "alert": "Possible request to be released detected", "threshold": 0.82 }
  ]
}
```

* **Lowering `threshold` (e.g., `0.72`):** Catches imperfect pronunciations or noisy speech more easily, with a slightly higher chance of false positives.
* **Raising `threshold` (e.g., `0.85`):** Requires closer spelling/pronunciation accuracy before triggering.

---

## Usage

### Run the Full SOS Monitor (Recommended)
Loads your custom `keywords.json` and your local fine-tuned model folder:

```powershell
python run_sos.py
```

* Speak any configured phrase (such as *"mujhe bachao"* or *"help me"*) during a recording window to trigger the alarm.
* Press **`Ctrl + C`** in the terminal at any time to stop either active listening or the alarm beep.

### Run the Standalone Module via CLI
You can also run `voice_distress_module.py` directly using its built-in default keywords and command-line flags:

```powershell
python voice_distress_module.py --duration 3 --model base
```

* `--duration`: Chunk recording length in seconds (`3` or `5`).
* `--model`: Path to a local CTranslate2 model directory or a standard Whisper model name (`tiny`, `base`, `small`).

---

## Extending Emergency Actions

To send an SMS, email, desktop notification, or API webhook when a distress keyword is confirmed, add your integration inside `trigger_emergency_action(alert_data: dict)` in `run_sos.py`:

```python
def trigger_emergency_action(alert_data: dict) -> None:
    print("\n--- EMERGENCY ACTION TRIGGERED ---")
    print(f"Matched Keyword : {alert_data['phrase']}")
    print(f"Spoken Words    : {alert_data['matched_text']}")
    print(f"Match Confidence: {alert_data['score'] * 100:.1f}%")
    print(f"Alert Message   : {alert_data['alert']}")
    # Add Twilio SMS, SMTP email, or FastAPI alert call here
```

---

## Troubleshooting

* **No speech detected / silent transcripts:** Check **Windows Settings > System > Sound > Input** to ensure your active microphone is selected as the default input device and its input volume is set to `85–100%`. Run `python -m sounddevice` to inspect available input devices.
* **Switching between your local model and pre-trained models:** In `run_sos.py`, `model_size=str(BASE_DIR)` loads your local `model.bin` checkpoint. Changing it to `model_size="small"` downloads and runs OpenAI's official `whisper-small` model instead.