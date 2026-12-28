"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { criar, permitido, hashGit } = require("../lib/atualizar");

function montar(remoto, sha = "a".repeat(40)) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "esc-at-"));
  fs.mkdirSync(path.join(raiz, "docs")); fs.mkdirSync(path.join(raiz, "dados"));
  fs.writeFileSync(path.join(raiz, "server.js"), "velho"); fs.writeFileSync(path.join(raiz, "config.json"), "segredo");
  const est = { sha, remoto, estragar: false };
  const buscar = async url => {
    const j = d => ({ ok: true, json: async () => d });
    if (url.includes("/commits/")) return j({ sha: est.sha });
    if (url.includes("/git/trees/")) return j({ tree: Object.entries(est.remoto).map(([p, c]) => ({ path: p, type: "blob", sha: hashGit(Buffer.from(c)) })) });
    const c = decodeURIComponent(url.split(est.sha + "/")[1]);
    return { ok: true, arrayBuffer: async () => Buffer.from(est.estragar ? "xx" : est.remoto[c]) };
  };
  return { raiz, est, at: criar({ raiz, buscar }), ler: c => fs.readFileSync(path.join(raiz, c), "utf8"), tem: c => fs.existsSync(path.join(raiz, c)) };
}

test("atualiza o programa e não toca em config, dados nem .bat", async () => {
  const m = montar({ "server.js": "novo", "docs/x.html": "oi", "config.json": "ataque", "dados/escuna.db": "ataque", "iniciar.bat": "ataque" });
  assert.equal(await m.at.baixar(), true);
  assert.equal(m.ler("server.js"), "velho");
  assert.equal(m.at.aplicar(), "aplicou");
  assert.equal(m.ler("server.js"), "novo"); assert.equal(m.ler("docs/x.html"), "oi");
  assert.equal(m.ler("config.json"), "segredo"); assert.equal(m.tem("dados/escuna.db"), false); assert.equal(m.tem("iniciar.bat"), false);
  m.at.confirmar();
  assert.equal(await m.at.baixar(), false); assert.equal(m.at.aplicar(), "nada");
});

test("versão que não liga volta para a anterior e não é baixada de novo", async () => {
  const m = montar({ "server.js": "quebrado", "docs/y.html": "novo" });
  await m.at.baixar(); m.at.aplicar();
  assert.equal(m.at.aplicar(), "testando"); assert.equal(m.at.aplicar(), "testando"); assert.equal(m.at.aplicar(), "voltou");
  assert.equal(m.ler("server.js"), "velho"); assert.equal(m.tem("docs/y.html"), false);
  assert.equal(await m.at.baixar(), false);
  m.est.sha = "b".repeat(40); m.est.remoto["server.js"] = "consertado";
  assert.equal(await m.at.baixar(), true); m.at.aplicar(); assert.equal(m.ler("server.js"), "consertado");
});

test("arquivo que chega estragado não é usado", async () => {
  const m = montar({ "server.js": "novo" }); m.est.estragar = true;
  await assert.rejects(m.at.baixar()); assert.equal(m.at.aplicar(), "nada"); assert.equal(m.ler("server.js"), "velho");
});

test("caminhos perigosos são recusados", () => {
  for (const c of ["../x", "docs/../config.json", "lib/../../x", "config.json", "dados/a", "iniciar.bat", "docs//x"]) assert.equal(permitido(c), false, c);
  for (const c of ["server.js", "docs/vendor/fonts.css", "lib/store.js"]) assert.equal(permitido(c), true, c);
});
