import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

SRC = Path(__file__).resolve().parent.parent / "docs" / "d365-agent.drawio"
OUT = Path(__file__).resolve().parent.parent / "docs" / "d365-agent-preview.png"

tree = ET.parse(SRC)
root = tree.getroot()
model = root.find("diagram/mxGraphModel")
page_w = int(model.get("pageWidth", "1600"))
page_h = int(model.get("pageHeight", "1200"))

containers = {"skills", "gates", "tools", "cfg"}
cells = {}
edges = []
for c in model.find("root"):
    if c.tag != "mxCell":
        continue
    cid = c.get("id")
    if c.get("edge") == "1":
        edges.append((cid, c.get("source"), c.get("target")))
        continue
    g = c.find("mxGeometry")
    if g is None:
        continue
    x = float(g.get("x", 0))
    y = float(g.get("y", 0))
    w = float(g.get("width", 0))
    h = float(g.get("height", 0))
    cells[cid] = {
        "x": x, "y": y, "w": w, "h": h,
        "style": c.get("style", ""),
        "value": c.get("value", ""),
    }

# --- overlap check -----------------------------------------------------
problems = []
items = [(cid, r) for cid, r in cells.items() if r["w"] > 0 and r["h"] > 0]
for i in range(len(items)):
    a, ra = items[i]
    for j in range(i + 1, len(items)):
        b, rb = items[j]
        ax2, ay2 = ra["x"] + ra["w"], ra["y"] + ra["h"]
        bx2, by2 = rb["x"] + rb["w"], rb["y"] + rb["h"]
        ox = min(ax2, bx2) - max(ra["x"], rb["x"])
        oy = min(ay2, by2) - max(ra["y"], rb["y"])
        if ox > 1 and oy > 1:
            a_in_b = ra["x"] >= rb["x"] and ra["y"] >= rb["y"] and ax2 <= bx2 and ay2 <= by2
            b_in_a = rb["x"] >= ra["x"] and rb["y"] >= ra["y"] and bx2 <= ax2 and by2 <= ay2
            if a_in_b or b_in_a:
                continue
            problems.append(f"overlap {a} <-> {b} ({ox:.0f}x{oy:.0f})")

for cid, s, t in edges:
    if s not in cells:
        problems.append(f"edge {cid}: missing source {s}")
    if t not in cells:
        problems.append(f"edge {cid}: missing target {t}")

print("cells:", len(cells), "edges:", len(edges))
print("problems:" if problems else "problems: none")
for p in problems:
    print(" -", p)

# --- rough render ------------------------------------------------------
scale = 0.62
img = Image.new("RGB", (int(page_w * scale), int(page_h * scale)), "white")
d = ImageDraw.Draw(img)

def font(size):
    for path in (
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()

def parse_color(s, default):
    m = re.search(r"fillColor=(#[0-9a-fA-F]{6})", s)
    return m.group(1) if m else default

def clean(v):
    v = re.sub(r"<br\s*/?>", "\n", v)
    v = re.sub(r"<[^>]+>", "", v)
    v = v.replace("&gt;", ">").replace("&lt;", "<").replace("&amp;", "&")
    return v

for cid, r in cells.items():
    x, y, w, h = (r["x"] * scale, r["y"] * scale, r["w"] * scale, r["h"] * scale)
    fill = parse_color(r["style"], "#ffffff")
    outline = "#666666"
    m = re.search(r"strokeColor=(#[0-9a-fA-F]{6})", r["style"])
    if m:
        outline = m.group(1)
    if "ellipse" in r["style"]:
        d.ellipse([x, y, x + w, y + h], fill=fill, outline=outline)
    else:
        d.rectangle([x, y, x + w, y + h], fill=fill, outline=outline)
    text = clean(r["value"])
    if not text:
        continue
    f = font(9 if "font-size:9px" in r["style"] else 10)
    lines = []
    for part in text.split("\n"):
        part = part.strip()
        while len(part) > 46 and len(lines) < 8:
            lines.append(part[:46])
            part = part[46:]
        if part:
            lines.append(part)
    ty = y + 4
    for line in lines[:9]:
        d.text((x + 5, ty), line, fill="#111111", font=f)
        ty += 12

for cid, s, t in edges:
    ra, rb = cells[s], cells[t]
    d.line([
        (ra["x"] * scale + ra["w"] * scale / 2, ra["y"] * scale + ra["h"] * scale / 2),
        (rb["x"] * scale + rb["w"] * scale / 2, rb["y"] * scale + rb["h"] * scale / 2),
    ], fill="#333333", width=2)

img.save(OUT)
print("preview:", OUT, img.size)
sys.exit(1 if problems else 0)
