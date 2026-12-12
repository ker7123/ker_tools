# SPDX-License-Identifier: GPL-3.0-or-later
# KER Log tile icon, 140x140 with a 5 px clear margin like the other ker7123 ID7 icons (ker_ambient, ker_cluster):
# dark rounded tile, light rim, three log lines and an orange arrow down into a tray (copy to USB).
# Supersampled 4x then downscaled. Needs Pillow.
#
#   python tools/make_icon.py <out.png>
import sys
from PIL import Image, ImageDraw

out = sys.argv[1] if len(sys.argv) > 1 else "ker_log_icon.png"
S = 4
N = 140 * S
img = Image.new("RGBA", (N, N), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([5 * S, 5 * S, N - 5 * S - 1, N - 5 * S - 1], radius=26 * S, fill=(196, 190, 184, 255))
d.rounded_rectangle([9 * S, 9 * S, N - 9 * S - 1, N - 9 * S - 1], radius=22 * S, fill=(26, 22, 20, 255))
grey = (150, 146, 142, 255)
white = (236, 236, 236, 255)
orange = (255, 140, 20, 255)
w = 7 * S
for i, (x1, col) in enumerate([(84, white), (72, grey), (60, grey)]):
    y = (34 + i * 16) * S
    d.line([(30 * S, y), (x1 * S, y)], fill=col, width=w)
    for x in (30 * S, x1 * S):
        d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=col)
# arrow
d.line([(98 * S, 30 * S), (98 * S, 78 * S)], fill=orange, width=9 * S)
d.polygon([(84 * S, 70 * S), (112 * S, 70 * S), (98 * S, 88 * S)], fill=orange)
# tray
tw = 8 * S
pts = [(32 * S, 90 * S), (32 * S, 108 * S), (108 * S, 108 * S), (108 * S, 90 * S)]
d.line(pts, fill=white, width=tw, joint="curve")
for (x, y) in pts:
    d.ellipse([x - tw // 2, y - tw // 2, x + tw // 2, y + tw // 2], fill=white)
img.resize((140, 140), Image.BOX).save(out)
