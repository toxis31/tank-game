"""Petit serveur web local pour le jeu de tank a 2 joueurs.

Lancement :  py server.py            (ouvre le navigateur tout seul)
             py server.py --port 9000 --no-browser
"""
import argparse
import threading
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

STATIC_DIR = Path(__file__).resolve().parent / "static"
HOST = "127.0.0.1"  # accessible uniquement depuis cet ordinateur


class GameHandler(SimpleHTTPRequestHandler):
    # Types fixes ici : sous Windows, le registre peut associer .js a text/plain.
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
    }

    def end_headers(self):
        # Pas de cache : une modification du jeu est visible des le rechargement.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *args):
        pass


class GameServer(ThreadingHTTPServer):
    # Sinon Windows laisse deux serveurs ecouter sur le meme port.
    allow_reuse_address = False
    # Le navigateur demande plusieurs fichiers a la fois : la file par defaut (5)
    # est trop courte et des fichiers pourraient ne pas se charger.
    request_queue_size = 64


def create_server(first_port, attempts=10):
    """Ouvre le premier port libre a partir de first_port."""
    handler = partial(GameHandler, directory=str(STATIC_DIR))
    for port in range(first_port, first_port + attempts):
        try:
            return GameServer((HOST, port), handler)
        except OSError:
            continue
    raise SystemExit(
        f"Aucun port libre entre {first_port} et {first_port + attempts - 1}."
    )


def main():
    parser = argparse.ArgumentParser(description="Jeu de tank a 2 joueurs")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--no-browser", action="store_true",
                        help="ne pas ouvrir le navigateur")
    args = parser.parse_args()

    server = create_server(args.port)
    url = f"http://{HOST}:{server.server_port}/"
    print(f"Jeu disponible sur {url}", flush=True)
    print("Ctrl+C pour arreter.", flush=True)

    if not args.no_browser:
        threading.Timer(0.5, webbrowser.open, [url]).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("Serveur arrete.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
