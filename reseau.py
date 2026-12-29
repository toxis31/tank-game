"""Serveur pour jouer a deux sur le meme reseau local (meme box, meme Wi-Fi).

    py reseau.py                      ouvre le jeu et affiche l'adresse a donner a l'autre joueur
    py reseau.py --port 9000 --sans-navigateur
    py reseau.py --hote 127.0.0.1     cet ordinateur seulement (pour les essais)

Il donne les pages du jeu, et rien d'autre, puis fait passer les messages d'un
joueur a l'autre par un WebSocket (/duel). Il ne connait pas les regles du jeu.
"""
import argparse
import base64
import binascii
import hashlib
import ipaddress
import json
import socket
import struct
import sys
import threading
import time
import traceback
import webbrowser
from collections import deque
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from socketserver import TCPServer, ThreadingMixIn

ROOT = Path(__file__).resolve().parent
PAGES = ("/Tank.html", "/Entrainement.html", "/Cours.html", "/version-realiste/Tank-realiste.html")
PING = 2                    # secondes entre deux « tu es toujours la ? »
SILENCE = 8                 # secondes sans nouvelles avant de liberer la place
MESSAGE_MAX = 256 * 1024    # octets
ATTENTE_MAX = 2 << 20       # octets en attente vers un joueur trop lent

# WebSocket (RFC 6455)
CLE_WS = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
SUITE, TEXTE, BINAIRE, FERMER, SONDE, REPONSE = 0, 1, 2, 8, 9, 10


def trame(genre, contenu=b""):
    """Une trame complete, du serveur vers le navigateur (donc sans masque)."""
    n = len(contenu)
    if n < 126:
        taille = struct.pack("!B", n)
    elif n < 65536:
        taille = struct.pack("!BH", 126, n)
    else:
        taille = struct.pack("!BQ", 127, n)
    return bytes([0x80 | genre]) + taille + contenu


def annonce(genre, **reste):
    return trame(TEXTE, json.dumps({"type": genre, **reste}, separators=(",", ":")).encode())


def demasquer(contenu, cle):
    n = len(contenu)
    masque = (cle * (n // 4 + 1))[:n]
    return (int.from_bytes(contenu, "little") ^ int.from_bytes(masque, "little")).to_bytes(n, "little")


class Fermeture(Exception):
    """La conversation est finie ; code = raison, au sens du RFC 6455."""

    def __init__(self, code, par_client=False):
        super().__init__(code)
        self.code, self.par_client = code, par_client


class Joueur:
    """Un navigateur connecte. Un fil lit, un autre ecrit : envoyer() n'attend jamais."""

    def __init__(self, prise, entree):
        self.prise, self.entree = prise, entree
        self.attente, self.poids = deque(), 0
        self.signal = threading.Condition()
        self.fini = False
        self.vu = time.monotonic()
        prise.settimeout(SILENCE)  # vaut pour la lecture et pour l'ecriture
        self.fil = threading.Thread(target=self.ecrire, daemon=True)
        self.fil.start()

    def envoyer(self, donnees, dernier=False):
        with self.signal:
            if self.fini:
                return
            self.attente.append(donnees)
            self.poids += len(donnees)
            self.fini = dernier
            trop = self.poids > ATTENTE_MAX
            self.signal.notify()
        if trop:
            self.couper()

    def couper(self):
        """Coupe net : les deux fils se reveillent, et celui qui lit libere la place."""
        with self.signal:
            self.fini = True
            self.attente.clear()
            self.signal.notify()
        try:
            self.prise.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass

    def ecrire(self):
        sonde = time.monotonic() + PING
        try:
            while True:
                with self.signal:
                    while not self.attente and not self.fini and time.monotonic() < sonde:
                        self.signal.wait(max(0.001, sonde - time.monotonic()))
                    if self.fini and not self.attente:
                        return
                    donnees = self.attente.popleft() if self.attente else b""
                    self.poids -= len(donnees)
                maintenant = time.monotonic()
                if maintenant >= sonde:
                    if maintenant - self.vu > SILENCE:
                        return self.couper()
                    self.prise.sendall(trame(SONDE))
                    sonde = maintenant + PING
                self.prise.sendall(donnees)
        except OSError:
            self.couper()

    def lire(self, n):
        contenu = self.entree.read(n)
        if len(contenu) < n:
            raise Fermeture(1006)
        return contenu

    def message(self):
        """Le prochain message texte complet. Repond aux sondes au passage."""
        morceaux, total, en_cours = [], 0, False
        while True:
            debut, taille = self.lire(2)
            genre, dernier = debut & 15, debut & 0x80
            masque, taille = taille & 0x80, taille & 127
            if debut & 0x70 or not masque:
                raise Fermeture(1002)
            if genre >= FERMER:
                if genre > REPONSE or not dernier or taille > 125:
                    raise Fermeture(1002)
            elif genre == BINAIRE:
                raise Fermeture(1003)
            elif genre > BINAIRE or (genre == SUITE) != en_cours:
                raise Fermeture(1002)
            if taille == 126:
                taille, = struct.unpack("!H", self.lire(2))
            elif taille == 127:
                taille, = struct.unpack("!Q", self.lire(8))
            if genre < FERMER and total + taille > MESSAGE_MAX:
                raise Fermeture(1009)
            cle = self.lire(4)
            contenu = demasquer(self.lire(taille), cle)
            self.vu = time.monotonic()
            if genre == FERMER:
                raise Fermeture(1000, par_client=True)
            if genre == SONDE:
                self.envoyer(trame(REPONSE, contenu))
            elif genre != REPONSE:
                morceaux.append(contenu)
                total += taille
                en_cours = not dernier
                if dernier:
                    texte = b"".join(morceaux)
                    try:
                        texte.decode("utf-8")
                    except UnicodeDecodeError:
                        raise Fermeture(1007)
                    return texte

    def terminer(self, fin):
        """Dit au revoir, puis laisse au navigateur le temps de lire ce qui precede."""
        self.envoyer(trame(FERMER, struct.pack("!H", fin.code)), dernier=True)
        self.fil.join(PING)
        if fin.par_client:
            return
        try:
            self.prise.shutdown(socket.SHUT_WR)
            self.prise.settimeout(PING)
            limite = time.monotonic() + PING
            while time.monotonic() < limite and self.prise.recv(65536):
                pass
        except OSError:
            pass


class Salle:
    """Les deux places. Le rang dans la liste est le numero de place : 0 = l'hote.

    Tous les envois se font sous le verrou : l'ordre des messages est le meme
    pour tout le monde. Ils ne bloquent pas, donc le verrou n'est jamais garde longtemps.
    """

    def __init__(self):
        self.verrou = threading.Lock()
        self.places = []

    def entrer(self, joueur):
        with self.verrou:
            if len(self.places) == 2:
                return False
            joueur.envoyer(annonce("bienvenue", place=len(self.places)))
            self.places.append(joueur)
            if len(self.places) == 2:
                for present in self.places:
                    present.envoyer(annonce("pret"))
            return True

    def relayer(self, joueur, texte):
        donnees = trame(TEXTE, texte)
        with self.verrou:
            for autre in self.places:
                if autre is not joueur:
                    autre.envoyer(donnees)

    def sortir(self, joueur):
        with self.verrou:
            place = self.places.index(joueur)
            del self.places[place]
            for reste in self.places:
                reste.envoyer(annonce("depart"))
                if place == 0:  # le joueur restant devient l'hote
                    reste.envoyer(annonce("bienvenue", place=0))


class Visite(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "DuelDeTanks", ""
    timeout = SILENCE
    disable_nagle_algorithm = True  # chaque message part tout de suite

    def log_message(self, *args):
        pass

    def adresse_locale(self):
        """Un site d'Internet peut faire pointer son nom de domaine vers cet ordinateur :
        on n'accepte qu'une adresse en chiffres, ou un nom de machine sans point."""
        nom = self.headers.get("Host", "").rpartition(":")[0] or self.headers.get("Host", "")
        try:
            return ipaddress.ip_address(nom.strip("[]")).is_private
        except ValueError:
            return bool(nom) and "." not in nom

    def do_GET(self):
        chemin = self.path.split("?")[0]
        if not self.adresse_locale():
            self.repondre(403, "Adresse refusée")
        elif chemin == "/":
            self.repondre(302, Location="/Tank.html")
        elif chemin in PAGES:
            try:
                page = (ROOT / chemin[1:]).read_bytes()
            except OSError:
                return self.repondre(404, "Page introuvable")
            self.repondre(200, page, "text/html")
        elif chemin == "/reseau.json":
            self.repondre(200, json.dumps({"adresses": self.server.adresses()}), "application/json")
        elif chemin == "/duel":
            self.duel()
        else:
            self.repondre(404, "Page introuvable")

    do_HEAD = do_GET

    def repondre(self, code, contenu=b"", genre="text/plain", **entetes):
        if isinstance(contenu, str):
            contenu = contenu.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", genre + "; charset=utf-8")
        self.send_header("Content-Length", str(len(contenu)))
        self.send_header("Cache-Control", "no-store")
        for nom, valeur in entetes.items():
            self.send_header(nom.replace("_", "-"), valeur)
        self.end_headers()
        if self.command != "HEAD":
            # Par morceaux : le delai maximal vaut pour chacun, pas pour toute la page.
            for i in range(0, len(contenu), 65536):
                self.wfile.write(contenu[i:i + 65536])

    def duel(self):
        lire = self.headers.get
        # Une page d'un autre site ne doit pas pouvoir prendre une place.
        origine = lire("Origin", "").partition("://")[2].lower()
        if not origine or origine != lire("Host", "").lower():
            return self.repondre(403, "Origine refusée")
        cle = lire("Sec-WebSocket-Key", "").strip()
        try:
            cle_bonne = len(base64.b64decode(cle, validate=True)) == 16
        except (binascii.Error, ValueError):
            cle_bonne = False
        if (self.command != "GET" or not cle_bonne or lire("Upgrade", "").lower() != "websocket"
                or "upgrade" not in lire("Connection", "").lower()):
            return self.repondre(400, "WebSocket attendu")
        if lire("Sec-WebSocket-Version") != "13":
            return self.repondre(426, "Version de WebSocket inconnue", Sec_WebSocket_Version="13")
        self.close_connection = True
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept",
                         base64.b64encode(hashlib.sha1((cle + CLE_WS).encode()).digest()).decode())
        self.end_headers()

        salle, joueur, fin = self.server.salle, Joueur(self.connection, self.rfile), Fermeture(1000)
        if salle.entrer(joueur):
            try:
                while True:
                    salle.relayer(joueur, joueur.message())
            except Fermeture as fermeture:
                fin = fermeture
            except OSError:
                fin = Fermeture(1006)
            finally:
                salle.sortir(joueur)
        else:
            joueur.envoyer(annonce("complet"))
        if fin.code == 1006:  # plus personne au bout du fil
            joueur.couper()
        else:
            joueur.terminer(fin)


class Serveur(ThreadingMixIn, TCPServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, hote, port):
        self.hote, self.salle = hote, Salle()
        super().__init__((hote, port), Visite)

    def server_bind(self):
        # Sinon Windows laisse deux programmes ecouter sur le meme port.
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

    def verify_request(self, request, client_address):
        """Seulement le reseau local (ou cet ordinateur), jamais Internet."""
        return ipaddress.ip_address(client_address[0]).is_private

    def handle_error(self, request, client_address):
        # Un navigateur qui s'en va n'est pas une erreur ; et on n'affiche jamais son adresse.
        if not isinstance(sys.exc_info()[1], OSError):
            traceback.print_exc()

    def adresses(self):
        port = self.server_address[1]
        hotes = adresses_locales() if self.hote in ("", "0.0.0.0") else [self.hote]
        return [f"http://{hote}:{port}" for hote in hotes]


def adresses_locales():
    """Les adresses de cet ordinateur sur le reseau local, la plus probable en premier."""
    trouvees = []
    try:
        # Rien n'est envoye : Windows dit seulement quelle carte reseau il choisirait.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as essai:
            essai.connect(("192.0.2.1", 9))
            trouvees.append(essai.getsockname()[0])
    except OSError:
        pass
    try:
        trouvees += [info[4][0] for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    trouvees = [ipaddress.ip_address(a) for a in dict.fromkeys(trouvees)]
    privees = [a for a in trouvees if a.is_private and not a.is_unspecified]
    normales = [a for a in privees if not a.is_loopback and not a.is_link_local]
    return [str(a) for a in normales or privees] or ["127.0.0.1"]


def ouvrir(hote, premier, essais=10):
    """Ouvre le premier port libre a partir de « premier »."""
    for port in range(premier, min(premier + essais, 65536)):
        try:
            return Serveur(hote, port)
        except OSError as probleme:
            erreur = probleme
    raise SystemExit(f"Impossible d'ouvrir un port à partir de {premier} : {erreur}")


def main():
    for sortie in (sys.stdout, sys.stderr):
        sortie.reconfigure(errors="replace")  # un accent inconnu de la console n'arrete rien
    options = argparse.ArgumentParser(description="Duel de tanks à deux sur le réseau local")
    options.add_argument("--port", type=int, default=8123)
    options.add_argument("--hote", default="0.0.0.0", help="adresse d'écoute (par défaut : toutes)")
    options.add_argument("--sans-navigateur", action="store_true", help="ne pas ouvrir le navigateur")
    choix = options.parse_args()
    if not 1 <= choix.port <= 65535:
        options.error("le port doit être entre 1 et 65535")

    serveur = ouvrir(choix.hote, choix.port)
    port = serveur.server_address[1]
    ici = f"http://{'localhost' if choix.hote in ('', '0.0.0.0', '127.0.0.1') else choix.hote}:{port}/"
    premiere, *autres = serveur.adresses()
    if port != choix.port:
        print(f"Le port {choix.port} est déjà pris (le jeu est peut-être ouvert dans une autre fenêtre).\n")
    print("Duel de tanks, à deux sur le même réseau\n")
    print(f"  Sur cet ordinateur : {ici}")
    print(f"  L'autre joueur ouvre : {premiere}/")
    if autres:
        print("  Si cette adresse ne marche pas : " + "  ".join(a + "/" for a in autres))
    print("\nLes deux appareils doivent être sur la même box ou le même Wi-Fi.")
    print("Au premier lancement, Windows peut demander une autorisation :")
    print("acceptez pour les réseaux privés (et publics si votre Wi-Fi est réglé sur « Public »).")
    print("\nLaissez cette fenêtre ouverte pendant la partie. Ctrl+C pour arrêter.", flush=True)

    if not choix.sans_navigateur:
        threading.Thread(target=webbrowser.open, args=[ici], daemon=True).start()
    try:
        serveur.serve_forever()
    except KeyboardInterrupt:
        print("Serveur arrêté.")
    finally:
        serveur.server_close()


if __name__ == "__main__":
    main()
