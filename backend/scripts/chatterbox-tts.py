#!/usr/bin/env python3
"""
Chatterbox TTS CLI wrapper.

Usage:
    python chatterbox-tts.py --ref <reference.wav> --text "<text>" --out <out.wav>

Spawned by the Node backend from backend/src/routes/admin.js for the
voice-test endpoint. Loads Chatterbox, generates speech conditioned on
the reference clip, writes output wav, exits.

Model + tokenizer are cached in ~/.cache/huggingface on first use.
"""

import argparse
import sys
import torch
import torchaudio as ta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ref',  required=True, help='reference wav for voice cloning (5-30s, mono, 22kHz+)')
    ap.add_argument('--text', required=True, help='text to synthesize')
    ap.add_argument('--out',  required=True, help='output wav path')
    args = ap.parse_args()

    # Import here so --help is fast and errors surface clearly
    try:
        from chatterbox.tts import ChatterboxTTS
    except ImportError as e:
        print(f"ERROR: chatterbox-tts not installed: {e}", file=sys.stderr)
        sys.exit(2)

    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = ChatterboxTTS.from_pretrained(device=device)

    wav = model.generate(args.text, audio_prompt_path=args.ref)
    ta.save(args.out, wav, model.sr)
    print(f"OK {args.out}", file=sys.stderr)


if __name__ == '__main__':
    main()
