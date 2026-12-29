@echo off
title Duel de tanks en reseau
cd /d "%~dp0"
if not exist reseau.py (
    echo Le fichier reseau.py est introuvable.
    echo Si le jeu est dans un fichier .zip, il faut d'abord extraire tout le dossier.
    goto fin
)

set PYTHON=py -3
%PYTHON% -c "" >nul 2>nul && goto lancer
set PYTHON=python
%PYTHON% -c "" >nul 2>nul && goto lancer
echo Python n'est pas installe sur cet ordinateur.
echo Il est gratuit : https://www.python.org/downloads/
echo Une fois Python installe, relancez ce fichier.
goto fin

:lancer
%PYTHON% reseau.py %*
if errorlevel 1 (
    echo.
    echo Le serveur s'est arrete a cause d'une erreur : voir le message ci-dessus.
)

:fin
echo.
pause
