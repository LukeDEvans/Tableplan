# make-loops.py SRC_DIR OUT_DIR — Blanket OGG → seamless, loudness-matched AAC loops (≥ 90 s)
# Trims leading/trailing silence, crossfades the end into the start (equal power, 300 ms)
# so the loop point never drops out, repeats to ≥ 90 s, matches loudness to −23 LUFS.
import sys, subprocess, numpy as np, tempfile, os, math, re
SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
MAP = {"rain": "rain", "thunderstorm": "storm", "ocean": "waves", "stream": "stream",
       "crickets": "summer-night", "wind": "wind", "birdsong": "birds", "fireplace": "fireplace"}
SR, XF = 44100, int(0.3 * 44100)
for sid, name in MAP.items():
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", f"{SRC}/{name}.ogg", "-ac", "2", "-ar", str(SR), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    a = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).astype(np.float64)
    loud = np.where(np.abs(a).max(axis=1) > 1e-3)[0]
    a = a[loud[0]:loud[-1] + 1]
    t = np.linspace(0, 1, XF)[:, None]
    head, body, tail = a[:XF], a[XF:-XF], a[-XF:]
    seam = tail * np.cos(t * np.pi / 2) + head * np.sin(t * np.pi / 2)
    loop = np.concatenate([body, seam])           # ends flowing into body's start
    reps = max(1, math.ceil(90 * SR / len(loop)))
    full = np.tile(loop, (reps, 1)).astype(np.float32)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as f: wav = f.name
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "-", "-c:a", "pcm_f32le", wav], input=full.tobytes(), check=True)
    m = subprocess.run(["ffmpeg", "-nostats", "-i", wav, "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True).stderr
    lufs = float(re.findall(r"I:\s+(-?[\d.]+) LUFS", m)[-1])
    gain = round(-23 - lufs, 2)
    out = f"{OUT}/{sid}-v1.m4a"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-af", f"volume={gain}dB,alimiter=limit=0.95:level=disabled", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", out], check=True)
    os.remove(wav)
    print(f"{sid:13s} loop {len(loop)/SR:6.1f}s x{reps}  {lufs:6.1f} LUFS → gain {gain:5.1f} dB  {os.path.getsize(out)//1024} KB")
