// Atualização automática do notebook: quando há internet, baixa do GitHub a versão
// publicada, confere cada arquivo e deixa pronta. Quem aplica é o ligar.js, ao ligar.
// Nunca toca em dados/, config.json nem nos arquivos .bat.
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const REPO = "luismiguelcardosob-stack/sistema-escuna";
const RAMO = "main";
const API = `https://api.github.com/repos/${REPO}`;
const CRU = `https://raw.githubusercontent.com/${REPO}`;

const permitido = c => /^(server\.js|ligar\.js|package\.json|(lib|docs|ferramentas)\/[\w.\-/]+)$/.test(c)
  && !c.split("/").some(p => p === "" || p === "." || p === "..");
const hashGit = b => crypto.createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");
const lerJson = arq => { try { return JSON.parse(fs.readFileSync(arq, "utf8")); } catch { return null; } };
function gravarJson(arq, d) {
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq + ".tmp", JSON.stringify(d));
  fs.renameSync(arq + ".tmp", arq);
}
function copiar(de, para) { fs.mkdirSync(path.dirname(para), { recursive: true }); fs.copyFileSync(de, para); }

function criar({ raiz, log = () => {}, buscar = fetch }) {
  const pasta = path.join(raiz, "dados", "atualizacao");
  const A = n => path.join(pasta, n);
  const PRONTO = A("pronto.json"), TESTE = A("teste.json"), VERSAO = A("versao.json"), RUIM = A("ruim.json");
  const novo = c => path.join(pasta, "novos", c), velho = c => path.join(pasta, "anterior", c);

  async function pegar(url) {
    const r = await buscar(url, { headers: { "User-Agent": "escuna-notebook" }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error("GitHub respondeu " + r.status);
    return r;
  }

  // Devolve true quando há uma versão nova pronta para aplicar.
  async function baixar() {
    const sha = (await (await pegar(`${API}/commits/${RAMO}`)).json()).sha;
    if (!/^[0-9a-f]{40}$/.test(sha || "")) throw new Error("resposta inesperada do GitHub");
    const pronto = lerJson(PRONTO);
    if (pronto && pronto.sha === sha) return true;
    if ((lerJson(VERSAO) || {}).sha === sha || (lerJson(RUIM) || {}).sha === sha) return Boolean(pronto);
    const arv = await (await pegar(`${API}/git/trees/${sha}?recursive=1`)).json();
    if (arv.truncated || !Array.isArray(arv.tree)) throw new Error("lista de arquivos incompleta");
    const mudou = arv.tree.filter(x => x.type === "blob" && permitido(x.path)).filter(x => {
      try { return hashGit(fs.readFileSync(path.join(raiz, x.path))) !== x.sha; } catch { return true; }
    });
    fs.rmSync(PRONTO, { force: true });
    fs.rmSync(A("novos"), { recursive: true, force: true });
    if (!mudou.length) { gravarJson(VERSAO, { sha, em: new Date().toISOString() }); return false; }
    for (const x of mudou) {
      const b = Buffer.from(await (await pegar(`${CRU}/${sha}/${x.path}`)).arrayBuffer());
      if (hashGit(b) !== x.sha) throw new Error("arquivo chegou diferente: " + x.path);
      fs.mkdirSync(path.dirname(novo(x.path)), { recursive: true });
      fs.writeFileSync(novo(x.path), b);
    }
    gravarJson(PRONTO, { sha, arquivos: mudou.map(x => x.path) });
    log(`Versão nova baixada (${mudou.length} arquivo(s)). Entra sozinha quando ninguém estiver usando.`);
    return true;
  }

  // Chamado pelo ligar.js antes do sistema. Se a versão nova não conseguir ligar 3 vezes, volta a anterior.
  function aplicar() {
    let t = lerJson(TESTE);
    if (t && t.copiado) {
      if (t.tentativas < 3) { gravarJson(TESTE, { ...t, tentativas: t.tentativas + 1 }); return "testando"; }
      for (const x of t.arquivos) {
        if (x.existia) copiar(velho(x.c), path.join(raiz, x.c)); else fs.rmSync(path.join(raiz, x.c), { force: true });
      }
      gravarJson(RUIM, { sha: t.sha });
      if (t.shaAntes) gravarJson(VERSAO, { sha: t.shaAntes }); else fs.rmSync(VERSAO, { force: true });
      fs.rmSync(TESTE, { force: true });
      log("A versão nova não ligou. Voltei para a anterior.");
      return "voltou";
    }
    if (!t) {
      const p = lerJson(PRONTO);
      if (!p) return "nada";
      if (!p.arquivos.length || !p.arquivos.every(c => permitido(c) && fs.existsSync(novo(c)))) { fs.rmSync(PRONTO, { force: true }); return "nada"; }
      fs.rmSync(A("anterior"), { recursive: true, force: true });
      const arquivos = p.arquivos.map(c => {
        const existia = fs.existsSync(path.join(raiz, c));
        if (existia) copiar(path.join(raiz, c), velho(c));
        return { c, existia };
      });
      t = { sha: p.sha, shaAntes: (lerJson(VERSAO) || {}).sha || null, arquivos, copiado: false, tentativas: 0 };
      gravarJson(TESTE, t);
    }
    // Se a energia cair aqui no meio, na próxima vez a cópia recomeça do zero.
    for (const x of t.arquivos) copiar(novo(x.c), path.join(raiz, x.c));
    gravarJson(VERSAO, { sha: t.sha, em: new Date().toISOString() });
    gravarJson(TESTE, { ...t, copiado: true, tentativas: 1 });
    fs.rmSync(PRONTO, { force: true });
    log("Sistema atualizado.");
    return "aplicou";
  }

  return {
    baixar, aplicar,
    confirmar: () => fs.rmSync(TESTE, { force: true }),
    temPronto: () => fs.existsSync(PRONTO),
    versao: () => lerJson(VERSAO),
  };
}
module.exports = { criar, permitido, hashGit };
