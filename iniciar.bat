@echo off
chcp 65001 >nul
title Sistema da escuna - NAO FECHE ESTA JANELA
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo O Node.js nao esta instalado neste notebook.
  echo Baixe em https://nodejs.org ^(botao LTS^), instale e abra este arquivo de novo.
  echo.
  pause
  exit /b
)
set ESCUNA_LOOP=1
:loop
node ligar.js
echo.
echo O sistema parou. Religando em 5 segundos...
echo ^(para desligar de vez, feche esta janela^)
timeout /t 5 >nul
goto loop
