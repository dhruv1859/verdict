"""Generate synthetic medicine pack & blister foil PNG images with glare, blur, and dot-matrix font."""
import json
import os
import random
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT_DIR = os.path.join("public", "datasets", "synthetic-packs")
os.makedirs(OUT_DIR, exist_ok=True)

# 5x7 dot-matrix bitmap glyphs for authentic punched/inkjet blister strip markings
DOT_FONT_5X7 = {
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "G": ["01110", "10001", "10000", "10111", "10001", "10001", "01110"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "J": ["00111", "00010", "00010", "00010", "10010", "10010", "01100"],
    "K": ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "Q": ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "X": ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "Z": ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
    "0": ["01110", "10011", "10101", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    "/": ["00001", "00010", "00100", "00100", "01000", "10000", "00000"],
    ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
    ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
}


def draw_dot_matrix(draw: ImageDraw.ImageDraw, x0: int, y0: int, text: str, dot_step: int = 4, radius: float = 1.45, color=(20, 32, 34, 235), jitter: float = 0.25) -> None:
    rng = random.Random(text)
    cx = x0
    for ch in text.upper():
        bitmap = DOT_FONT_5X7.get(ch, DOT_FONT_5X7[" "])
        for r, row in enumerate(bitmap):
            for c, bit in enumerate(row):
                if bit == "1":
                    jx = rng.uniform(-jitter, jitter)
                    jy = rng.uniform(-jitter, jitter)
                    px = cx + c * dot_step + jx
                    py = y0 + r * dot_step + jy
                    draw.ellipse([px - radius, py - radius, px + radius, py + radius], fill=color)
        cx += 6 * dot_step + 2


def make_foil_background(w: int, h: int, seed: int) -> Image.Image:
    rng = random.Random(seed)
    img = Image.new("RGBA", (w, h), (206, 214, 213, 255))
    draw = ImageDraw.Draw(img)

    # Brushed aluminum horizontal grain
    for y in range(h):
        shade = 198 + int(16 * ((y % 7) / 7.0)) + rng.randint(-5, 5)
        draw.line([(0, y), (w, y)], fill=(shade, shade + 4, shade + 3, 255))

    # Blister pocket crimp cross-hatch along bottom & top margins
    for x in range(8, w, 14):
        draw.line([(x, 0), (x, 26)], fill=(168, 178, 177, 160), width=1)
        draw.line([(x, h - 26), (x, h)], fill=(168, 178, 177, 160), width=1)

    # Embossed capsule blister shadows in top zone
    for i in range(4):
        bx = 55 + i * 135
        draw.rounded_rectangle([bx, 34, bx + 92, 82], radius=22, fill=(182, 192, 190, 255), outline=(145, 156, 155, 255), width=2)
        draw.rounded_rectangle([bx + 6, 40, bx + 86, 76], radius=18, fill=(224, 230, 229, 255))
    return img


def apply_glare(img: Image.Image, angle_offset: int = 0) -> Image.Image:
    w, h = img.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    # Bright diagonal fluorescent tube glare across the batch stamping zone
    pts = [
        (130 + angle_offset, 0),
        (245 + angle_offset, 0),
        (415 + angle_offset, h),
        (295 + angle_offset, h),
    ]
    d.polygon(pts, fill=(255, 255, 255, 195))
    overlay = overlay.filter(ImageFilter.GaussianBlur(radius=9))
    return Image.alpha_composite(img, overlay)


PACK_SPECS = [
    {
        "id": "syn-pack-01-clean-dotmatrix",
        "filename": "pack_01_calcium_d3_dotmatrix_clean.png",
        "title": "Calcium + Vitamin D3 (Dot-Matrix Clean)",
        "product": "CALCIUM + VITAMIN D3 TAB IP",
        "batchLabel": "MT-25D55",
        "ocrSimulated": "MT-25D55",
        "mfg": "APR-24",
        "exp": "APR/2026",
        "faults": ["dot_matrix"],
        "expectedVerdict": "MATCH",
        "ocrConfidence": 0.94,
        "notes": "Punched 5x7 dot-matrix ink on brushed aluminum blister strip.",
    },
    {
        "id": "syn-pack-02-foil-glare",
        "filename": "pack_02_calcium_d3_foil_glare.png",
        "title": "Calcium + Vitamin D3 (Heavy Specular Glare)",
        "product": "CALCIUM + VITAMIN D3 TAB IP",
        "batchLabel": "MT-25D55",
        "ocrSimulated": "MT-25D5S",
        "mfg": "APR-24",
        "exp": "04/2026",
        "faults": ["dot_matrix", "glare"],
        "expectedVerdict": "NEAR MATCH",
        "ocrConfidence": 0.82,
        "notes": "Tube-light specular reflection partially washes out trailing '5' into 'S'.",
    },
    {
        "id": "syn-pack-03-motion-blur",
        "filename": "pack_03_saline_motion_blur.png",
        "title": "Normal Saline 0.9% (Motion Blur + Dot-Matrix)",
        "product": "SODIUM CHLORIDE INJ 0.9%",
        "batchLabel": "NS-24L08",
        "ocrSimulated": "NS-24L0B",
        "mfg": "11/2024",
        "exp": "10/2026",
        "faults": ["dot_matrix", "blur"],
        "expectedVerdict": "NEAR MATCH",
        "ocrConfidence": 0.73,
        "notes": "Hand-shake blur turns '8' into 'B'; Laplacian sharpness gate triggers hold-steady hint.",
    },
    {
        "id": "syn-pack-04-glare-blur-combo",
        "filename": "pack_04_amox_pediatric_glare_blur.png",
        "title": "Amoxycillin Pediatric Syrup (Glare + Blur)",
        "product": "AMOXYCILLIN ORAL SUSP IP",
        "batchLabel": "AMX-24B08",
        "ocrSimulated": "AMX-24808",
        "mfg": "FEB-24",
        "exp": "JAN-26",
        "faults": ["dot_matrix", "glare", "blur"],
        "expectedVerdict": "NEAR MATCH",
        "ocrConfidence": 0.76,
        "notes": "Combined glare + blur turns 'B' into '8' on high-priority pediatric suspension.",
    },
    {
        "id": "syn-pack-05-spurious-inverted",
        "filename": "pack_05_cifdoz_spurious_inverted_date.png",
        "title": "Cifdoz-500 (Spurious / Impossible Date Typo)",
        "product": "CIFDOZ-500 CEFADROXIL IP",
        "batchLabel": "CFZ-500-B19",
        "ocrSimulated": "CFZ-500-B19",
        "mfg": "JUL-27",
        "exp": "JUN-26",
        "faults": ["dot_matrix"],
        "expectedVerdict": "MATCH",
        "ocrConfidence": 0.91,
        "notes": "Real CDSCO anomaly case: Mfg JUL-27 chronologically after Exp JUN-26.",
    },
    {
        "id": "syn-pack-06-unlisted-sister",
        "filename": "pack_06_calcium_unlisted_sister.png",
        "title": "Calcium + D3 Sister Lot MT-25D91 (Unlisted)",
        "product": "CALCIUM + VITAMIN D3 TAB IP",
        "batchLabel": "MT-25D91",
        "ocrSimulated": "MT-25D91",
        "mfg": "APR-24",
        "exp": "04/2026",
        "faults": ["dot_matrix", "glare"],
        "expectedVerdict": "NOT LISTED",
        "ocrConfidence": 0.92,
        "notes": "Unlisted lot inside active MT-25D55..D82 failure series; raises Sister-Batch Advisory.",
    },
    {
        "id": "syn-pack-07-unlisted-clean",
        "filename": "pack_07_paracetamol_unlisted.png",
        "title": "Paracetamol 500 mg (Clean Unlisted Control)",
        "product": "PARACETAMOL TAB IP 500MG",
        "batchLabel": "PCM-99Z12",
        "ocrSimulated": "PCM-99Z12",
        "mfg": "01/2025",
        "exp": "12/2027",
        "faults": ["dot_matrix"],
        "expectedVerdict": "NOT LISTED",
        "ocrConfidence": 0.97,
        "notes": "Unlisted control pack; displays 25 silent states honesty stamp.",
    },
]


def main() -> None:
    w, h = 620, 260
    font_header = ImageFont.load_default()
    manifest_items = []

    for idx, spec in enumerate(PACK_SPECS):
        img = make_foil_background(w, h, seed=100 + idx)
        draw = ImageDraw.Draw(img)

        # Product header strip
        draw.rectangle([28, 96, w - 28, 130], fill=(8, 64, 75, 225))
        draw.text((40, 107), spec["product"], fill=(246, 248, 247, 255), font=font_header)

        # Dot-matrix stamped batch, mfg, exp
        draw_dot_matrix(draw, 36, 146, f"B.NO: {spec['batchLabel']}", dot_step=4, radius=1.5)
        draw_dot_matrix(draw, 36, 188, f"MFG:{spec['mfg']}  EXP:{spec['exp']}", dot_step=3, radius=1.25)

        if "blur" in spec["faults"]:
            img = img.filter(ImageFilter.GaussianBlur(radius=1.7))

        if "glare" in spec["faults"]:
            img = apply_glare(img, angle_offset=(idx * 28) % 90)

        out_path = os.path.join(OUT_DIR, spec["filename"])
        img.convert("RGB").save(out_path, format="PNG")
        manifest_items.append({**spec, "imageUrl": f"/datasets/synthetic-packs/{spec['filename']}"})
        print(f"Generated {out_path}")

    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest_items, f, indent=2)


if __name__ == "__main__":
    main()
