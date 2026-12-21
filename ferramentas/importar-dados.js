// Importa dados para o notebook do barco.
//
// Serve para duas coisas:
//  1. Trazer os dados que já estão no Claude: no sistema aberto no Claude,
//     use o botão "Baixar cópia dos dados" (Configurações > Segurança). Vem um arquivo
//     backup-escunas-AAAA-MM-DD.json.
//  2. Restaurar um backup automático (pasta dados/backups).
//
// Uso (com o sistema FECHADO):
//   node ferramentas/importar-dados.js caminho/do/backup.json
//
// Não apaga nada que já exista: cada documento do arquivo é gravado por cima
// do documento de mesmo id. Depois, sobe para a nuvem sozinho.

"use strict";
process.removeAllListeners("warning");
const fs = require("fs");
const path = require("path");
const http = require("http");
const { abrir } = require("../lib/store");

const arq = process.argv[2];
if (!arq) { console.error("Uso: node ferramentas/importar-dados.js backup.json"); process.exit(1); }

function servidorLigado() {
  return new Promise(ok => {
    const req = http.get("http://localhost:3000/api/health", r => { r.resume(); ok(true); });
    req.on("error", () => ok(false));
    req.setTimeout(1500, () => { req.destroy(); ok(false); });
  });
}

(async () => {
  if (await servidorLigado()) {
    console.error("O sistema está ligado. Feche a janela do sistema (ou aperte Ctrl+C nela) e rode de novo.");
    process.exit(1);
  }
  const bruto = JSON.parse(fs.readFileSync(arq, "utf8"));
  const dados = bruto.dados || bruto;
  if (!dados || typeof dados !== "object") throw new Error("Arquivo sem dados.");

  const store = abrir(path.join(__dirname, "..", "dados"));
  let total = 0;
  const resumo = [];
  for (const [col, lista] of Object.entries(dados)) {
    if (!Array.isArray(lista) || !/^[A-Za-z0-9_]{1,64}$/.test(col)) continue;
    const ops = [];
    for (const item of lista) {
      if (!item || item.id == null) continue;
      const { id, ...resto } = item;
      ops.push({ col, id: String(id), tipo: "set", dados: resto });
    }
    for (let i = 0; i < ops.length; i += 500) store.aplicarLote(ops.slice(i, i + 500));
    total += ops.length;
    resumo.push(`${col}: ${ops.length}`);
  }
  store.db.close();
  console.log("Importado: " + total + " registros");
  console.log("  " + resumo.join("\n  "));
  console.log("\nPronto. Ligue o sistema de novo. Os dados sobem para a nuvem sozinhos quando houver internet.");
  if (!dados.config || !dados.config.some(d => d.id === "seg")) {
    console.log("\nATENÇÃO: o arquivo não traz as senhas (Configurações > Segurança). Entre como dono e cadastre as senhas de novo.");
  }
})().catch(e => { console.error("Erro: " + e.message); process.exit(1); });
