"""Fabrique les pages autonomes a partir du dossier src.

    py construire.py          assemble Tank.html, Entrainement.html, Cours.html
                              et version-realiste/Tank-realiste.html
    py construire.py --c      recompile aussi src/nn.c (demande : py -m pip install ziglang)

Chaque page contient tout ce qu'il lui faut (code, styles, 3D, calculs en C) :
elle s'ouvre d'un double-clic, sans serveur ni connexion.
"""
import base64
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
PAGES_C = 16  # memoire minimale du module C, en pages de 64 ko (voir NN_PAGES)
REAL = ROOT / "version-realiste"
PAGES = {"index.html": "Tank.html", "train.html": "Entrainement.html", "cours.html": "Cours.html"}
REAL_PAGE = "version-realiste/Tank-realiste.html"


def read(name):
    return (SRC / name).read_text(encoding="utf-8")


def compile_variant(*options):
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder) / "nn.wasm"
        subprocess.run([
            sys.executable, "-m", "ziglang", "cc", "-target", "wasm32-freestanding",
            "-O3", "-ffast-math", "-msimd128", "-mbulk-memory", "-fno-builtin", "-fno-sanitize=all",
            "-Wall", "-Wextra", "-Wno-unused-parameter", "-nostdlib", "-s",
            "-Wl,--no-entry", "-Wl,--import-memory", "-Wl,--export=__heap_base",
            *options, "-Wl,-z,stack-size=65536", f"-Wl,--initial-memory={PAGES_C * 65536}", "-o", str(out), str(SRC / "nn.c"),
        ], check=True)
        return out.read_bytes()


def compile_c():
    """nn.c -> nn-wasm.js : deux variantes du module WebAssembly, en base64."""
    plain, fast = compile_variant(), compile_variant("-mrelaxed-simd")
    text = ("// Fichier produit par construire.py --c a partir de nn.c : ne pas modifier a la main.\n"
            f'const NN_PAGES = {PAGES_C}, NN_WASM = "{base64.b64encode(plain).decode()}";\n'
            f'const NN_WASM_FMA = "{base64.b64encode(fast).decode()}";\n')
    (SRC / "nn-wasm.js").write_bytes(text.encode("utf-8"))
    print(f"nn.c compile : {len(plain)} + {len(fast)} octets")


def in_script(code):
    """Un script place dans une page ne doit pas contenir la balise qui le ferme."""
    return re.sub(r"</(script)", r"<\\/\1", code, flags=re.I)


def worker_url(name):
    """Le code d'un « worker » et de ses dependances, dans une adresse blob:."""
    code = read(name)
    call = re.search(r"importScripts\((.*?)\);\n", code)
    parts = [read(n) for n in re.findall(r'"(.*?)"', call.group(1))]
    whole = "\n".join(parts + [code.replace(call.group(0), "")])
    text = in_script(json.dumps(whole, ensure_ascii=False)).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    return f'URL.createObjectURL(new Blob([{text}], {{ type: "text/javascript" }}))'


def script(name):
    code = read(name)
    code = re.sub(r'new Worker\("(.*?)"\)', lambda m: f"new Worker({worker_url(m.group(1))})", code)
    return code


def module(code):
    """view3d.js et three.js, reunis : un module ne peut pas en charger un autre sans serveur."""
    found = re.search(r'import \* as THREE from "\./(.*?)";', code)
    library = base64.b64encode((SRC / found.group(1)).read_bytes()).decode()
    return code.replace(found.group(0), f'const THREE = await import("data:text/javascript;base64,{library}");')


def build_page(source, target, view=None):
    html = read(source)
    html = re.sub(r'<link rel="stylesheet" href="(.*?)">',
                  lambda m: f"<style>\n{read(m.group(1))}</style>", html)
    html = re.sub(r'<script src="(.*?)"></script>',
                  lambda m: f"<script>\n{in_script(script(m.group(1)))}</script>", html)
    html = re.sub(r'<script type="module" src="(.*?)"></script>',
                  lambda m: f'<script type="module">\n{in_script(module(view or read(m.group(1))))}</script>', html)
    if view:  # memes regles, memes menus ; seuls l'affichage 3D et les liens changent
        html = html.replace("<body>", '<body class="realiste">')
        html = html.replace("<title>Duel de tanks", "<title>Duel de tanks, version réaliste")
        html = html.replace('href="realiste.html">Version réaliste', 'href="../Tank.html">Version d\'origine')
    for old, new in PAGES.items():
        new = "../" + new if view else new
        html = re.sub(rf'(href ?= ?")' + re.escape(old), lambda m: m.group(1) + new, html)
    html = re.sub(r'(href ?= ?")realiste\.html', lambda m: m.group(1) + REAL_PAGE, html)
    left = re.findall(r'(?:src|href)="(?!data:|#)[^"$]*\.(?:js|css)"', html)
    if left:
        raise SystemExit(f"{target} depend encore de : {left}")
    (ROOT / target).write_bytes(html.encode("utf-8"))
    print(f"{target} : {len(html.encode('utf-8')) // 1024} ko")


if __name__ == "__main__":
    if "--c" in sys.argv:
        compile_c()
    for source, target in PAGES.items():
        build_page(source, target)
    parts = sorted(REAL.glob("[0-9]-*.js"))
    build_page("index.html", REAL_PAGE, "\n".join(part.read_text(encoding="utf-8") for part in parts))
