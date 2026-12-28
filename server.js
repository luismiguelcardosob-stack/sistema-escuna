// Servidor do Sistema da escuna, para rodar no notebook do barco.
//
// Funciona 100% sem internet: os celulares entram no Wi-Fi do barco e abrem
// o endereço que aparece nesta janela. Tudo o que um aparelho lança aparece
// na hora nos outros (caixa, bar, cozinha).
//
// Quando a Starlink tem sinal, sincroniza com a nuvem (backup em casa e
// vouchers lançados em terra). Não precisa de "npm install": só do Node 22.13+.

"use strict";
process.removeAllListeners("warning");
process.on("warning", w => { if (w.name !== "ExperimentalWarning") console.warn(w); });

try { require("node:sqlite"); }
catch (e) {
  console.error("\nEste Node.js é antigo demais (" + process.version + "). Instale a versão LTS mais nova em https://nodejs.org e abra de novo.\n");
  process.exit(1);
}

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { abrir } = require("./lib/store");
const { criarNuvem } = require("./lib/nuvem");
const { criarBackup } = require("./lib/backup");
const { criarContas } = require("./lib/contas");
const atualizador = require("./lib/atualizar");

const VERSAO = "1.0.0";
const RAIZ = __dirname;
const PUBLICO = path.join(RAIZ, "docs");
const DADOS = path.join(RAIZ, "dados");
const ARQUIVOS = path.join(DADOS, "arquivos");
const BACKUPS = path.join(DADOS, "backups");
const CFG_PATH = path.join(RAIZ, "config.json");
fs.mkdirSync(ARQUIVOS, { recursive: true });

function log(m) { console.log(`[${new Date().toLocaleString("pt-BR")}] ${m}`); }

// ---------- configuração ----------
function lerConfig() {
  if (!fs.existsSync(CFG_PATH)) {
    const cfg = {
      porta: 3000,
      pinAdmin: String(crypto.randomInt(100000, 999999)),
      backupMinutos: 30,
      nuvem: { url: "", chavePublica: "", email: "", senha: "" },
    };
    fs.writeFileSync(CFG_PATH, JSON.stringify(cfg, null, 2));
    log("Criei o arquivo config.json.");
  }
  return JSON.parse(fs.readFileSync(CFG_PATH, "utf8"));
}
const cfg = lerConfig();

const store = abrir(DADOS);
const contas = criarContas(store.db);

const atualiza = atualizador.criar({ raiz: RAIZ, log });
let ultimaGravacao = Date.now();

// ---------- tempo real (aparelhos conectados) ----------
const ouvintes = new Set();
function avisar(cols) {
  const msg = `data: ${JSON.stringify({ cols, seq: store.lseq })}\n\n`;
  for (const res of ouvintes) { try { res.write(msg); } catch {} }
}
// Batimento a cada 10 s: o celular percebe rápido se perdeu o Wi-Fi.
setInterval(() => { for (const res of ouvintes) { try { res.write('data: {"ping":1}\n\n'); } catch {} } }, 10000);

const nuvem = criarNuvem({
  store, cfg: cfg.nuvem, pastaArquivos: ARQUIVOS, pastaBackups: BACKUPS, log,
  aoMudar: cols => avisar(cols),
});
const backup = criarBackup({
  store, pasta: BACKUPS, minutos: Number(cfg.backupMinutos) || 30, log,
  aoCriar: () => nuvem.cutucar(),
});

// ---------- contas e permissões ----------
const PAPEIS_OK = new Set(["gerente", "caixa", "funcionario", "cozinha", "bar", "vendedor", "admin"]);

function tokenDe(req, url) {
  // O canal de tempo real (EventSource) não manda cabeçalhos: aceita pela URL.
  return String(req.headers["x-escuna-token"] || url.searchParams.get("t") || "");
}
function aparelhoDe(req, url) {
  const c = contas.sessao(tokenDe(req, url));
  if (!c) return null;
  const id = String(req.headers["x-escuna-aparelho"] || url.searchParams.get("a") || "");
  if (id !== c.id) return null;
  return { id: c.id, nome: c.nome, email: c.email, dono: c.dono };
}
function ipDe(req) { return String(req.socket.remoteAddress || "?"); }

function aprovado(ap) {
  if (!ap) return false;
  if (ap.dono) return true;
  const acc = store.lerDoc("acessos", ap.id);
  return Boolean(acc && PAPEIS_OK.has(acc.papel));
}

// O que um aparelho ainda não liberado pelo administrador pode gravar:
// só o próprio pedido de acesso, o próprio contador de senha errada e a auditoria.
function podeGravarSemAcesso(ap, op) {
  if (op.col === "acessos" && op.id === ap.id && op.tipo === "set" && op.dados && op.dados.papel === "pendente") return true;
  if (op.col === "trava" && op.id === ap.id) return true;
  if (op.col === "auditoria" && op.tipo === "set") return true;
  return false;
}

// ---------- utilidades http ----------
function json(res, status, obj) {
  const b = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(b);
}

function lerCorpo(req, limite = 25 * 1024 * 1024) {
  return new Promise((ok, falha) => {
    const partes = []; let n = 0;
    req.on("data", c => {
      n += c.length;
      if (n > limite) { falha(Object.assign(new Error("arquivo grande demais"), { status: 413 })); req.destroy(); return; }
      partes.push(c);
    });
    req.on("end", () => ok(Buffer.concat(partes)));
    req.on("error", falha);
  });
}
async function lerJson(req) {
  const b = await lerCorpo(req, 5 * 1024 * 1024);
  try { return b.length ? JSON.parse(b.toString("utf8")) : {}; }
  catch { throw Object.assign(new Error("JSON inválido"), { status: 400 }); }
}

const TIPOS = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

function servirEstatico(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const alvo = path.normalize(path.join(PUBLICO, rel));
  if (!alvo.startsWith(PUBLICO + path.sep)) return json(res, 403, { erro: "proibido" });
  fs.stat(alvo, (e, s) => {
    if (e || !s.isFile()) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("Não encontrado"); }
    const ext = path.extname(alvo).toLowerCase();
    const cache = ext === ".woff2" || alvo.includes(`${path.sep}vendor${path.sep}`) ? "public, max-age=604800" : "no-cache";
    res.writeHead(200, { "Content-Type": TIPOS[ext] || "application/octet-stream", "Cache-Control": cache, "Content-Length": s.size });
    fs.createReadStream(alvo).pipe(res);
  });
}

function novoId(n = 20) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.randomBytes(n);
  let s = ""; for (let i = 0; i < n; i++) s += A[b[i] % A.length];
  return s;
}

// ---------- rotas ----------
async function rotear(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;

  if (p === "/api/health") return json(res, 200, { app: "escuna", versao: VERSAO, modo: "barco" });

  if (p === "/api/status") {
    return json(res, 200, {
      versao: VERSAO, ligadoDesde: inicio, aparelhosConectados: ouvintes.size,
      nuvem: nuvem.status(), ultimoBackup: backup.ultimo(),
      atualizacao: { versao: atualiza.versao(), esperando: atualiza.temPronto() },
    });
  }

  if ((p === "/api/entrar" || p === "/api/registrar") && req.method === "POST") {
    const b = await lerJson(req);
    const ctx = { ip: ipDe(req), pinAdmin: cfg.pinAdmin };
    const r = p === "/api/registrar" ? contas.registrar(b, ctx) : contas.entrar(b, ctx);
    const cols = store.aplicarLote([{ col: "_dispositivos", id: r.id, tipo: "set", dados: { nome: r.nome, ts: Date.now() } }]);
    avisar(cols); nuvem.cutucar();
    log(`${p === "/api/registrar" ? "Conta criada" : "Entrou"}: ${r.nome} <${r.email}>${r.dono ? " (administrador)" : ""}`);
    return json(res, 200, r);
  }

  if (p.startsWith("/_blob/") && req.method === "GET") {
    const id = p.slice(7);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return json(res, 400, { erro: "id inválido" });
    const arq = path.join(ARQUIVOS, id);
    let info = store.db.prepare("SELECT tipo FROM arquivos WHERE id = ?").get(id);
    if (!fs.existsSync(arq)) {
      // Foto lançada em terra que ainda não desceu: busca na nuvem agora.
      const baixado = await nuvem.baixarArquivo(`blobs/${id}`).catch(() => null);
      if (!baixado) { res.writeHead(404); return res.end(); }
      fs.writeFileSync(arq, baixado.corpo);
      store.db.prepare("INSERT OR REPLACE INTO arquivos(id, tipo, nome, tamanho, na_nuvem, criado) VALUES(?, ?, '', ?, 1, ?)")
        .run(id, baixado.tipo, baixado.corpo.length, Date.now());
      info = { tipo: baixado.tipo };
    }
    res.writeHead(200, { "Content-Type": (info && info.tipo) || "application/octet-stream", "Cache-Control": "private, max-age=604800" });
    return fs.createReadStream(arq).pipe(res);
  }

  if (!p.startsWith("/api/")) return servirEstatico(req, res, url);

  // Daqui para baixo precisa estar identificado.
  const ap = aparelhoDe(req, url);
  if (!ap) return json(res, 401, { erro: "Aparelho não identificado" });

  if (p === "/api/eu") return json(res, 200, { id: ap.id, nome: ap.nome, email: ap.email, dono: ap.dono });

  if (p === "/api/sair" && req.method === "POST") { contas.sair(tokenDe(req, url)); return json(res, 200, { ok: true }); }

  if (p === "/api/trocar-senha" && req.method === "POST") {
    const b = await lerJson(req);
    contas.trocarSenha(ap.id, b, { ip: ipDe(req) });
    return json(res, 200, { ok: true });
  }

  if (p === "/api/eventos") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write(`retry: 2000\ndata: ${JSON.stringify({ cols: [], seq: store.lseq, ola: true })}\n\n`);
    ouvintes.add(res);
    req.on("close", () => ouvintes.delete(res));
    return;
  }

  if (p === "/api/consultar" && req.method === "POST") {
    const b = await lerJson(req);
    const ok = aprovado(ap);
    if (b.id != null) {
      const liberado = ok || (b.col === "acessos" && b.id === ap.id) || (b.col === "trava" && b.id === ap.id);
      const data = liberado ? store.lerDoc(String(b.col), String(b.id)) : null;
      return json(res, 200, { existe: Boolean(data), data });
    }
    let docs = [];
    if (ok) docs = store.consultar(String(b.col), b.filtros || [], b.ordem || null, b.limite || null);
    else if (b.col === "acessos") { const d = store.lerDoc("acessos", ap.id); if (d) docs = [{ id: ap.id, data: d }]; }
    return json(res, 200, { docs });
  }

  if (p === "/api/gravar" && req.method === "POST") {
    const b = await lerJson(req);
    const ops = Array.isArray(b.ops) ? b.ops : [];
    if (!ops.length) return json(res, 200, { ok: true });
    if (!aprovado(ap)) {
      const proibida = ops.find(op => !podeGravarSemAcesso(ap, op));
      if (proibida) return json(res, 403, { erro: "Seu acesso ainda não foi liberado pelo administrador", codigo: "permission_denied" });
    }
    ultimaGravacao = Date.now();
    const cols = store.aplicarLote(ops.map(o => ({ opId: o.opId, col: String(o.col), id: String(o.id), tipo: o.tipo, dados: o.dados })));
    if (cols.length) { avisar(cols); nuvem.cutucar(); }
    return json(res, 200, { ok: true });
  }

  if (p === "/api/arquivo" && req.method === "POST") {
    if (!aprovado(ap)) return json(res, 403, { erro: "sem acesso", codigo: "permission_denied" });
    const corpo = await lerCorpo(req);
    const id = novoId(24);
    fs.writeFileSync(path.join(ARQUIVOS, id), corpo);
    const tipo = String(req.headers["content-type"] || "application/octet-stream").slice(0, 100);
    const nome = decodeURIComponent(String(req.headers["x-nome"] || "")).slice(0, 200);
    store.db.prepare("INSERT INTO arquivos(id, tipo, nome, tamanho, na_nuvem, criado) VALUES(?, ?, ?, ?, 0, ?)").run(id, tipo, nome, corpo.length, Date.now());
    nuvem.cutucar();
    return json(res, 200, { id, url: `/_blob/${id}` });
  }

  if (p === "/api/backup-agora" && req.method === "POST") {
    if (!ap.dono) return json(res, 403, { erro: "só o administrador" });
    const nome = backup.fazer("pedido pelo administrador");
    return json(res, 200, { ok: true, nome });
  }

  return json(res, 404, { erro: "rota não encontrada" });
}

const inicio = new Date().toISOString();
const servidor = http.createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "same-origin");
  rotear(req, res).catch(e => {
    const st = e.status || 500;
    if (st >= 500) log("Erro: " + (e.stack || e.message));
    if (!res.headersSent) json(res, st, { erro: e.message || "erro" });
    else try { res.end(); } catch {}
  });
});
servidor.keepAliveTimeout = 65000;

servidor.on("error", e => {
  if (e.code === "EADDRINUSE") {
    if (process.env.ESCUNA_LIGAR) atualiza.confirmar(); // o programa ligou bem; só a porta está ocupada
    log(`A porta ${cfg.porta} já está em uso. O sistema já está aberto em outra janela? Feche a outra e abra de novo.`);
    process.exit(1);
  }
  throw e;
});

servidor.listen(Number(cfg.porta) || 3000, "0.0.0.0", () => {
  const porta = Number(cfg.porta) || 3000;
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === "IPv4" && !i.internal).map(i => i.address);
  console.log("");
  console.log("==============================================================");
  console.log("  SISTEMA DA ESCUNA ligado (funciona sem internet)");
  console.log("");
  console.log("  Neste notebook:  http://localhost:" + porta);
  for (const ip of ips) console.log("  Nos celulares:   http://" + ip + ":" + porta);
  console.log("  (ou, se funcionar no celular: http://" + os.hostname().toLowerCase() + ".local:" + porta + ")");
  console.log("");
  if (contas.total() === 0) {
    console.log("  PRIMEIRO ACESSO: abra o endereço acima, toque em \"Criar conta\" e,");
    console.log("  no campo PIN do administrador, digite: " + cfg.pinAdmin);
    console.log("  (assim a sua conta vira a do dono. O PIN só serve para isso.)");
  } else {
    console.log("  PIN para criar outra conta de dono: " + cfg.pinAdmin + "  (está em config.json)");
  }
  console.log("  Situação da nuvem e backups: http://localhost:" + porta + "/status.html");
  console.log("  NÃO feche esta janela enquanto o sistema estiver em uso.");
  console.log("==============================================================");
  console.log("");
  nuvem.iniciar();
  backup.iniciar();
  setInterval(() => { store.limparOpsAntigas(); contas.limpar(); }, 6 * 3600 * 1000);
  cuidarAtualizacao();
});

// Só quando ligado pelo iniciar.bat, que religa sozinho. Para desativar: "atualizar": false no config.json.
function cuidarAtualizacao() {
  if (!process.env.ESCUNA_LIGAR) return;
  setTimeout(() => atualiza.confirmar(), 15000);
  if (cfg.atualizar === false) return;
  const procurar = () => atualiza.baixar().catch(() => {}); // sem internet: tenta de novo depois
  setTimeout(procurar, 60000);
  setInterval(procurar, 30 * 60000);
  setInterval(() => {
    // Troca de versão só depois de 30 minutos sem nenhum lançamento.
    if (process.env.ESCUNA_LOOP && atualiza.temPronto() && Date.now() - ultimaGravacao > 30 * 60000) {
      log("Entrando na versão nova…");
      desligar();
    }
  }, 60000);
}

function desligar() {
  log("Desligando com segurança…");
  try { backup.fazer("ao desligar"); } catch {}
  try { store.db.close(); } catch {}
  process.exit(0);
}
process.on("SIGINT", desligar);
process.on("SIGTERM", desligar);
