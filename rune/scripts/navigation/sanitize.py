"""Copies the paired navigation proof (EFT-365) for upload, and pairs its videos.

The stage's Rex server is its own, so no other session is on screen. Text evidence has this Mac's
home, user and host names replaced; stills are hard-linked unchanged and videos re-encoded whole, and must be looked at
before they are uploaded.

usage: python3 -I sanitize.py STAGE/raw OUT
"""
import getpass, glob, os, re, shutil, socket, subprocess, sys

raw, out = sys.argv[1:3]
os.makedirs(out, exist_ok=True)
secrets = {os.path.expanduser("~"): "~", getpass.getuser(): "[user]", socket.gethostname().split(".")[0]: "[host]"}


def scrub(text):
    for secret, mark in sorted(secrets.items(), key=lambda s: -len(s[0])):
        text = re.sub(re.escape(secret), mark, text, flags=re.I)
    return text


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


for f in glob.glob(raw + "/*/*"):
    name = os.path.basename(f)
    if f.endswith(".png"):
        # Stills are not rewritten: link them where the stage's disk allows, so each exists once.
        dest = os.path.join(out, name)
        if os.path.exists(dest):
            os.remove(dest)
        try:
            os.link(f, dest)
        except OSError:
            shutil.copy(f, dest)
    elif f.endswith((".json", ".jsonl", ".yml")):
        open(os.path.join(out, name), "w").write(scrub(open(f).read()))

h264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "26", "-r", "24"]
ffmpeg("-i", raw + "/electron/electron.webm", "-vf", "scale=1600:1000", *h264, out + "/electron.mp4")
runes = [raw + f"/rune/rune-{w}.mp4" for w in ("refused", "main") if os.path.exists(raw + f"/rune/rune-{w}.mp4")]
ffmpeg(*sum((["-i", r] for r in runes), []), "-filter_complex",
       "".join(f"[{i}:v]scale=1600:1000,setsar=1,fps=24[v{i}];" for i in range(len(runes)))
       + "".join(f"[v{i}]" for i in range(len(runes))) + f"concat=n={len(runes)}:v=1[v]",
       "-map", "[v]", *h264, out + "/rune.mp4")
# Side by side, aligned at the start only: Rune's recorder skips frames where nothing changes.
ffmpeg("-i", out + "/electron.mp4", "-i", out + "/rune.mp4", "-filter_complex",
       "[0:v]scale=960:600[l];[1:v]scale=960:600[r];[l][r]hstack=inputs=2:shortest=0[v]",
       "-map", "[v]", *h264, out + "/paired-electron-left-rune-right.mp4")

# Phase-aligned pairs: the stills both halves took at the same step, each scaled to the same
# 960 x 600 half, so the renderer's 772-point zoomed page reads at the size of Rune's.
phases = [("1-refused", "rune-refused-1-refused"), ("2-link", "rune-main-2-link"), ("3-opened", "rune-main-3-opened"),
          ("4-back", "rune-main-4-back"), ("5-tabs", "rune-main-5-tabs"), ("6-folded", "rune-main-6-folded"),
          ("7-zoomed", "rune-main-7-zoomed")]
half = "scale=960:600:force_original_aspect_ratio=decrease,pad=960:600:(ow-iw)/2:(oh-ih)/2,setsar=1"
pairs = []
for phase, rune in phases:
    e, r = out + f"/electron-{phase}.png", out + f"/{rune}.png"
    if os.path.exists(e) and os.path.exists(r):
        pair = out + f"/pair-{phase}-electron-left-rune-right.jpg"
        ffmpeg("-i", e, "-i", r, "-filter_complex", f"[0:v]{half}[l];[1:v]{half}[r];[l][r]hstack", pair)
        pairs.append(pair)
ffmpeg(*sum((["-loop", "1", "-t", "2.5", "-i", p] for p in pairs), []), "-filter_complex",
       "".join(f"[{i}:v]fps=24,setsar=1[v{i}];" for i in range(len(pairs)))
       + "".join(f"[v{i}]" for i in range(len(pairs))) + f"concat=n={len(pairs)}:v=1[v]",
       "-map", "[v]", *h264, out + "/paired-phases-electron-left-rune-right.mp4")

left = [f for f in glob.glob(out + "/*") if f.endswith((".json", ".jsonl", ".yml"))
        and any(re.search(re.escape(s), open(f).read(), re.I) for s in secrets)]
print("secrets left in text:", left)
