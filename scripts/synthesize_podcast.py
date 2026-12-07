#!/usr/bin/env python3
"""
Zero-ffmpeg neural TTS podcast synthesizer (`scripts/synthesize_podcast.py`).

Uses `rany2/edge-tts` for dual-host Chinese neural speech synthesis (24kHz 48kbps mono MP3),
strips intermediate ID3v2/ID3v1 and Xing/Info/VBRI header frames per dialogue turn,
inserts valid 24kHz 48kbps mono MPEG-2 Layer 3 silence frames between turns, writes clean
ID3v2.3 tags via `mutagen`, and outputs exact JSON metadata (`bytes`, `durationSeconds`,
`format`) to stdout.

All temporary segment files are created exclusively inside `tempfile.TemporaryDirectory()`.

Usage:
  uv run --with edge-tts --with mutagen python3 scripts/synthesize_podcast.py \
    --input data/curated/podcasts/2026-12-07.json \
    --output /tmp/episode-2026-12-07.mp3
"""

import argparse
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import edge_tts
from mutagen.id3 import COMM, ID3, TALB, TDRC, TIT2, TPE1, TRCK, ID3NoHeaderError
from mutagen.mp3 import MP3

DEFAULT_HOST_A_VOICE = "zh-CN-YunxiNeural"
DEFAULT_HOST_B_VOICE = "zh-CN-XiaoxiaoNeural"

# MPEG-2 Layer 3, 48 kbps, 24000 Hz, mono, no CRC, no padding:
# Header = 0xFF 0xF3 0x64 0xC4; frame length = floor(72 * 48000 / 24000) = 144 bytes; duration = 576/24000 = 24 ms
MPEG2_L3_24KHZ_48KBPS_MONO_SILENCE_FRAME = b"\xff\xf3\x64\xc4" + (b"\x00" * 140)
MPEG2_L3_FRAME_DURATION_MS = 24.0

# MPEG bitrate and sample-rate tables for robust frame boundary parsing
BITRATE_TABLE = {
    # (mpeg_version_id, layer_id): [idx 0..15] in kbps
    # version_id: 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
    # layer_id: 1 = Layer III
    (3, 1): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
    (2, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
    (0, 1): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
}

SAMPLE_RATE_TABLE = {
    3: [44100, 48000, 32000, 0],
    2: [22050, 24000, 16000, 0],
    0: [11025, 12000, 8000, 0],
}


def strip_id3_tags(raw: bytes) -> bytes:
    """Strip leading ID3v2 tag(s) and trailing ID3v1 tag from an MP3 byte buffer."""
    start = 0
    end = len(raw)

    # Strip one or more leading ID3v2 headers
    while end - start >= 10 and raw[start : start + 3] == b"ID3":
        flags = raw[start + 5]
        size_bytes = raw[start + 6 : start + 10]
        if any(b & 0x80 for b in size_bytes):
            break
        tag_size = (
            ((size_bytes[0] & 0x7F) << 21)
            | ((size_bytes[1] & 0x7F) << 14)
            | ((size_bytes[2] & 0x7F) << 7)
            | (size_bytes[3] & 0x7F)
        )
        footer_len = 10 if (flags & 0x10) else 0
        start += 10 + tag_size + footer_len

    # Strip trailing ID3v1 (128 bytes starting with "TAG")
    if end - start >= 128 and raw[end - 128 : end - 125] == b"TAG":
        end -= 128

    return raw[start:end]


def parse_mpeg_header(data: bytes, offset: int) -> tuple[int, int, int, int] | None:
    """
    Parse a 4-byte MPEG Layer 3 frame header at `offset`.
    Returns (frame_len, sample_rate, bitrate_kbps, version_id) or None if invalid.
    """
    if offset + 4 > len(data):
        return None
    b0, b1, b2, b3 = data[offset], data[offset + 1], data[offset + 2], data[offset + 3]
    if b0 != 0xFF or (b1 & 0xE0) != 0xE0:
        return None

    version_id = (b1 >> 3) & 0x03
    layer_id = (b1 >> 1) & 0x03
    bitrate_idx = (b2 >> 4) & 0x0F
    sr_idx = (b2 >> 2) & 0x03
    padding = (b2 >> 1) & 0x01

    if version_id == 1 or layer_id != 1 or bitrate_idx in (0, 15) or sr_idx == 3:
        return None

    bitrates = BITRATE_TABLE.get((version_id, layer_id))
    sample_rates = SAMPLE_RATE_TABLE.get(version_id)
    if not bitrates or not sample_rates:
        return None

    bitrate_kbps = bitrates[bitrate_idx]
    sample_rate = sample_rates[sr_idx]
    if bitrate_kbps <= 0 or sample_rate <= 0:
        return None

    coeff = 144 if version_id == 3 else 72
    frame_len = (coeff * bitrate_kbps * 1000) // sample_rate + padding
    if frame_len < 4 or offset + frame_len > len(data):
        return None

    return (frame_len, sample_rate, bitrate_kbps, version_id)


def extract_clean_mp3_frames(raw: bytes) -> bytes:
    """
    Strip ID3v2/ID3v1 tags and any Xing/Info/VBRI header frames, returning only
    contiguous valid MPEG Layer 3 audio frames.
    """
    stripped = strip_id3_tags(raw)
    frames: list[bytes] = []
    pos = 0
    total = len(stripped)

    while pos + 4 <= total:
        parsed = parse_mpeg_header(stripped, pos)
        if parsed is None:
            pos += 1
            continue
        frame_len, _sr, _br, _ver = parsed
        frame = stripped[pos : pos + frame_len]
        # Skip VBR/LAME Info/Xing/VBRI metadata frames if present at start
        if not frames and (b"Xing" in frame[:64] or b"Info" in frame[:64] or b"VBRI" in frame[:64]):
            pos += frame_len
            continue
        frames.append(frame)
        pos += frame_len

    return b"".join(frames)


def build_silence_bytes(duration_ms: int) -> bytes:
    """Build valid 24kHz 48kbps mono MPEG-2 Layer 3 silence frames for `duration_ms`."""
    if duration_ms <= 0:
        return b""
    frame_count = max(1, round(duration_ms / MPEG2_L3_FRAME_DURATION_MS))
    return MPEG2_L3_24KHZ_48KBPS_MONO_SILENCE_FRAME * frame_count


async def synthesize_turn(text: str, voice: str, out_path: Path, retries: int = 3) -> bytes:
    last_err: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            communicate = edge_tts.Communicate(text=text, voice=voice)
            await communicate.save(str(out_path))
            raw = out_path.read_bytes()
            clean = extract_clean_mp3_frames(raw)
            if len(clean) < 144:
                raise RuntimeError(f"Synthesized turn produced too few valid MP3 frames ({len(clean)} bytes)")
            return clean
        except Exception as err:
            last_err = err
            if attempt < retries:
                await asyncio.sleep(1.2 * attempt)
    raise RuntimeError(f"Failed to synthesize turn after {retries} attempts: {last_err}")


async def synthesize_episode(
    episode: dict,
    output_path: Path,
    host_a_voice: str,
    host_b_voice: str,
    pause_ms: int,
) -> dict:
    dialogue = episode.get("dialogue") or []
    if not dialogue:
        raise ValueError("Episode dialogue is empty")

    pause_bytes = build_silence_bytes(pause_ms)
    lead_silence = build_silence_bytes(240)
    tail_silence = build_silence_bytes(360)

    segments: list[bytes] = [lead_silence]

    with tempfile.TemporaryDirectory(prefix="alpha-radar-podcast-") as tmp_dir:
        tmp_root = Path(tmp_dir)
        for idx, turn in enumerate(dialogue):
            speaker = turn.get("speaker")
            text = str(turn.get("text") or "").strip()
            if not text:
                continue
            voice = host_a_voice if speaker == "host_a" else host_b_voice
            seg_path = tmp_root / f"turn-{idx:03d}-{speaker}.mp3"
            print(
                f"[synthesize_podcast] Turn {idx + 1}/{len(dialogue)} ({speaker} / {voice}, {len(text)} chars)...",
                file=sys.stderr,
            )
            clean_frames = await synthesize_turn(text, voice, seg_path)
            segments.append(clean_frames)
            if idx < len(dialogue) - 1:
                segments.append(pause_bytes)

    segments.append(tail_silence)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(b"".join(segments))

    # Write clean ID3v2.3 metadata once on the final concatenated MP3
    try:
        tags = ID3(str(output_path))
        tags.delete()
    except ID3NoHeaderError:
        tags = ID3()

    ep_num = episode.get("episodeNumber", 1)
    title = str(episode.get("title") or f"Alpha Radar EP {ep_num}")
    date_str = str(episode.get("date") or "")
    summary = str(episode.get("summary") or "")

    tags.add(TIT2(encoding=3, text=title))
    tags.add(TALB(encoding=3, text="Alpha Radar Hub — AI 算力与开源微播客"))
    tags.add(TPE1(encoding=3, text="Alpha Radar Hub"))
    tags.add(TRCK(encoding=3, text=str(ep_num)))
    if date_str:
        tags.add(TDRC(encoding=3, text=date_str[:4]))
    if summary:
        tags.add(COMM(encoding=3, lang="zho", desc="Summary", text=summary))
    tags.save(str(output_path), v2_version=3)

    # Measure authoritative final duration and file size via mutagen
    mp3_info = MP3(str(output_path))
    duration_seconds = max(1, int(round(mp3_info.info.length)))
    file_bytes = output_path.stat().st_size

    return {
        "outputPath": str(output_path),
        "bytes": file_bytes,
        "durationSeconds": duration_seconds,
        "format": "audio/mpeg",
        "sampleRate": mp3_info.info.sample_rate,
        "bitrate": mp3_info.info.bitrate,
        "channels": mp3_info.info.channels,
        "turnsSynthesized": len(dialogue),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Synthesize dual-host podcast MP3 without ffmpeg.")
    parser.add_argument("--input", required=True, help="Path to curated podcast episode JSON")
    parser.add_argument("--output", required=True, help="Output MP3 path (recommended in system tmpdir)")
    parser.add_argument("--host-a-voice", default=DEFAULT_HOST_A_VOICE, help="Edge TTS voice for host_a")
    parser.add_argument("--host-b-voice", default=DEFAULT_HOST_B_VOICE, help="Edge TTS voice for host_b")
    parser.add_argument("--pause-ms", type=int, default=420, help="Silence duration in ms between dialogue turns")
    args = parser.parse_args()

    input_path = Path(args.input).resolve()
    output_path = Path(args.output).resolve()

    episode = json.loads(input_path.read_text(encoding="utf-8"))
    result = asyncio.run(
        synthesize_episode(
            episode=episode,
            output_path=output_path,
            host_a_voice=args.host_a_voice,
            host_b_voice=args.host_b_voice,
            pause_ms=args.pause_ms,
        )
    )
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
