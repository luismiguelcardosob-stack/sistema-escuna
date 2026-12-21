// Esqueci a senha de uma conta do barco.
//
// Uso (com o sistema FECHADO):
//   node ferramentas/redefinir-senha.js email@da.pessoa.com NovaSenha123
//
// Troca a senha e desconecta a pessoa de todos os aparelhos.

"use strict";
process.removeAllListeners("warning");
const path = require("path");
const http = require("http");
const { abrir } = require("../lib/store");
const { criarContas } = require("../lib/contas");

const [email, nova] = process.argv.slice(2);
if (!email || !nova) { console.error("Uso: node ferramentas/redefinir-senha.js email NovaSenha"); process.exit(1); }

const req = http.get("http://localhost:3000/api/health", r => { r.resume(); console.error("O sistema está ligado. Feche a janela do sistema e rode de novo."); process.exit(1); });
req.on("error", () => {
  const store = abrir(path.join(__dirname, "..", "dados"));
  try {
    const c = criarContas(store.db).redefinirSenha(email, nova);
    console.log(`Senha de ${c.nome} <${c.email}> trocada. Ligue o sistema de novo.`);
  } catch (e) { console.error("Erro: " + e.message); process.exit(1); }
  store.db.close();
});
req.setTimeout(1500, () => req.destroy());
