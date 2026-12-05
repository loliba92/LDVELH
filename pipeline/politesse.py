"""Arrêt poli : un site qui répond 403 ou 429 n'est plus interrogé pendant le reste de l'exécution."""
from urllib.parse import urlparse

import requests

REFUS = (403, 429)
_bloques = set()


class Refus(requests.HTTPError):
    """Le site a refusé (403 ou 429), ou il est déjà mis de côté pour cette exécution."""


def _hote(url):
    return urlparse(str(url)).netloc.lower()


def get(url, http=requests, **kw):
    """http.get avec arrêt sur 403 ou 429 : l'événement est journalisé, puis plus aucune requête vers cet hôte."""
    hote = _hote(url)
    if hote in _bloques:
        raise Refus(f"{hote} mis de côté pour cette exécution (refus précédent)")
    rep = http.get(url, **kw)
    code = getattr(rep, "status_code", 200)
    if code in REFUS:
        _bloques.add(hote)
        print(f"  Refus HTTP {code} de {hote} : plus aucune requête vers ce site pendant cette exécution.", flush=True)
        raise Refus(f"HTTP {code} ({hote})")
    return rep


def reinitialiser():
    _bloques.clear()
