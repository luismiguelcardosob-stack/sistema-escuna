// Converte o HTML do artefato "Sistema da escuna" (do Claude) na versão offline.
//
// Uso:  node ferramentas/importar-artefato.js caminho/do/artefato.html
//
// Quando o sistema for melhorado no Claude, baixe o HTML novo do artefato e
// rode este comando de novo: ele refaz o public/index.html.
//
// O que ele muda:
//  - carrega o claude-local.js antes de tudo (banco local, login, fotos…);
//  - troca as fontes do Google por cópias locais;
//  - troca as bibliotecas de PDF (internet) por cópias locais em public/vendor.

"use strict";
const fs = require("fs");
const path = require("path");

const origem = process.argv[2];
if (!origem) { console.error("Uso: node ferramentas/importar-artefato.js artefato.html"); process.exit(1); }
let html = fs.readFileSync(origem, "utf8");
const antes = html.length;

function trocar(de, para, obrigatorio = true) {
  const n = html.split(de).length - 1;
  if (!n && obrigatorio) throw new Error("Não encontrei no artefato: " + de);
  html = html.split(de).join(para);
  return n;
}

// 1. Fontes locais
html = html.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>\s*/g, "");
html = html.replace(/<link[^>]+fonts\.gstatic\.com[^>]*>\s*/g, "");

// 2. Bibliotecas de PDF locais
trocar("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js", "vendor/jspdf.umd.min.js");
trocar("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/", "vendor/");
const sobrou = html.match(/https:\/\/cdnjs\.cloudflare\.com[^'"\s)]*/g);
if (sobrou) throw new Error("Há bibliotecas da internet que ainda não têm cópia local: " + [...new Set(sobrou)].join(", "));

// 3. Camada local, antes de qualquer script do sistema
const cabeca = `<head>
<script src="nuvem-config.js"></script>
<script src="claude-local.js"></script>
<link rel="stylesheet" href="vendor/fonts.css">
<link rel="manifest" href="manifest.json">
<meta name="theme-color" content="#0b2447">`;
if (!/<head>/i.test(html)) throw new Error("O artefato não tem <head>");
html = html.replace(/<head>/i, cabeca);

const destino = path.join(__dirname, "..", "public", "index.html");
fs.writeFileSync(destino, html);
console.log(`Pronto: ${destino} (${antes} → ${html.length} bytes)`);
