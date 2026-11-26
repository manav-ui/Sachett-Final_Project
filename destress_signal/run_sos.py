import json
import os
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from voice_distress_module import VoiceDistressMonitor


BASE_DIR = Path(__file__).resolve().parent
SACHETT_WEBHOOK_URL = os.environ.get(
    "SACHETT_WEBHOOK_URL",
    f"http://127.0.0.1:{os.environ.get('PORT', '3000')}/api/sos/voice-alert",
)


def load_keywords(filename: str = "keywords.json") -> list[dict]:
    keywords_path = BASE_DIR / filename
    data = json.loads(keywords_path.read_text(encoding="utf-8"))
    return data["keywords"]


def trigger_emergency_action(alert_data: dict) -> None:
    """Send matched keyword and last spoken sentence to SACHETT backend."""
    last_sentence = alert_data.get("transcript", alert_data["matched_text"])
    payload = {
        "phrase": alert_data["phrase"],
        "matched_text": alert_data["matched_text"],
        "score": alert_data["score"],
        "alert": alert_data["alert"],
        "last_sentence": last_sentence,
        "sms_preview": f"I need help! Last heard: '{last_sentence}'",
        "timestamp": datetime.now().isoformat(),
    }

    print("\n--- SENDING VOICE ALERT TO SACHETT ---")
    print(f"Matched Keyword : {payload['phrase']}")
    print(f"Last Sentence   : {payload['last_sentence']}")
    print(f"Confidence      : {payload['score'] * 100:.1f}%")

    req = urllib.request.Request(
        SACHETT_WEBHOOK_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            print(f"[SACHETT] Alert delivered (HTTP {resp.status}).")
    except urllib.error.URLError as exc:
        print(f"[Warn] Could not reach SACHETT server at {SACHETT_WEBHOOK_URL}: {exc}")


if __name__ == "__main__":
    keywords_list = load_keywords("keywords.json")

    detector = VoiceDistressMonitor(
        chunk_duration=5,
        model_size=str(BASE_DIR),
        device="cpu",
        keywords=keywords_list,
    )

    while True:
        matched_alert = detector.start()
        if not matched_alert:
            break
        print(f"Temporary transcript saved at: {detector.transcript_temp_path}")
        trigger_emergency_action(matched_alert)