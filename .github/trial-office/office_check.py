"""TRIAL BRANCH ONLY: office/PDF smoke on a root image plus the public Debian
office packages a downstream layer adds (docx, xlsx, pdf, zh-TW pdf, bzip2).
Runs as uid 1000, --network none. Prints one line per check, exits non-zero on
any mismatch."""
import os, re, shutil, subprocess, sys, tarfile, tempfile
import docx, openpyxl, pypdf
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont

d = tempfile.mkdtemp(prefix="office-")
zh = "渥屋科技 行政備忘錄：發票、報價單"
p = os.path.join(d, "t.docx"); doc = docx.Document(); doc.add_paragraph(zh); doc.save(p)
assert docx.Document(p).paragraphs[0].text == zh; print("docx ok")
p = os.path.join(d, "t.xlsx"); wb = openpyxl.Workbook(); wb.active.append([zh, 3]); wb.save(p)
assert openpyxl.load_workbook(p).active["A1"].value == zh; print("xlsx ok")
# Embedded TrueType CJK font (WenQuanYi), read back by pypdf, pdftotext, pdffonts.
pdfmetrics.registerFont(TTFont("WQY", "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc", subfontIndex=0))
p = os.path.join(d, "zh.pdf"); c = canvas.Canvas(p, pagesize=A4); c.setFont("WQY", 16); c.drawString(72, 760, zh); c.save()
assert zh in pypdf.PdfReader(p).pages[0].extract_text()
out = subprocess.run(["pdftotext", p, "-"], check=True, capture_output=True, text=True).stdout
assert zh in out, out
fonts = subprocess.run(["pdffonts", p], check=True, capture_output=True, text=True).stdout
assert re.search(r"WenQuanYi\S*\s+TrueType.*\byes\b", fonts), fonts
print("zh pdf (embedded WQY) ok")
# Non-embedded CJK font: poppler must find a CJK face through fontconfig (Noto CJK in the root image).
pdfmetrics.registerFont(UnicodeCIDFont("MSung-Light"))
p2 = os.path.join(d, "cid.pdf"); c = canvas.Canvas(p2, pagesize=A4); c.setFont("MSung-Light", 16); c.drawString(72, 760, zh); c.save()
r = subprocess.run(["pdftoppm", "-r", "50", "-png", p2, os.path.join(d, "page")], capture_output=True, text=True)
assert r.returncode == 0 and "Couldn't find a font" not in r.stderr, r.stderr
png = [f for f in os.listdir(d) if f.startswith("page") and f.endswith(".png")]
assert png and os.path.getsize(os.path.join(d, png[0])) > 1000, png
match = subprocess.run(["fc-match", "MSung-Light:lang=zh-tw", "family"], capture_output=True, text=True).stdout.strip()
print("zh pdf (non-embedded CID font) rendered by pdftoppm via fontconfig:", match)
# bzip2 through tar, as Paseo's speech models need.
src = os.path.join(d, "f"); open(src, "w").write("ok")
subprocess.run(["tar", "-cjf", os.path.join(d, "f.tar.bz2"), "-C", d, "f"], check=True)
os.remove(src); subprocess.run(["tar", "-xjf", os.path.join(d, "f.tar.bz2"), "-C", d], check=True)
assert open(src).read() == "ok"; print("tar.bz2 ok")
for b in ("ffmpeg", "rclone"): print(f"{b}: {shutil.which(b) or 'absent'}")
shutil.rmtree(d); print("OFFICE_OK")
