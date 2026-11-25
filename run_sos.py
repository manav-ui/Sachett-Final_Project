import json
from pathlib import Path
from voice_distress_module import VoiceDistressMonitor


BASE_DIR = Path(__file__).resolve().parent


def load_keywords(filename: str = "keywords.json") -> list[dict]:
    keywords_path = BASE_DIR / filename
    data = json.loads(keywords_path.read_text(encoding="utf-8"))
    return data["keywords"]


def trigger_emergency_action(alert_data: dict) -> None:
    """Runs after a distress keyword matches and beeping stops."""
    print("\n--- EMERGENCY ACTION TRIGGERED ---")
    print(f"Matched Keyword : {alert_data['phrase']}")
    print(f"Spoken Words    : {alert_data['matched_text']}")
    print(f"Match Confidence: {alert_data['score'] * 100:.1f}%")
    print(f"Alert Message   : {alert_data['alert']}")


if __name__ == "__main__":
    keywords_list = load_keywords("keywords.json")

    # Change chunk_duration to 3 or 5 seconds as needed
    detector = VoiceDistressMonitor(
        chunk_duration=5,
        model_size=str(BASE_DIR),
        device="cpu",
        keywords=keywords_list,
    )

    matched_alert = detector.start()
    print(f"Temporary transcript saved at: {detector.transcript_temp_path}")

    if matched_alert:
        trigger_emergency_action(matched_alert)
    
print(detector.transcript_temp_path.read_text(encoding="utf-8"))