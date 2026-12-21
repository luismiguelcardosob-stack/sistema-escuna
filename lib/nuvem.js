// Sincronização do notebook do barco com a nuvem (Supabase), pela Starlink.
//
// - Sobe tudo o que mudou no barco e desce tudo o que mudou em terra
//   (por exemplo, um voucher lançado em casa).
// - Sem internet, nada se perde: as mudanças ficam marcadas e sobem quando
//   o sinal voltar. Tenta de novo sozinho, cada vez com um intervalo maior.
// - Também sobe as fotos (comprovantes, vouchers) e os backups de 30 em 30 min.

"use strict";
const fs = require("fs");
const path = require("path");

const BUCKET = "escuna";

function criarNuvem({ store, cfg, pastaArquivos, pastaBackups, aoMudar, log }) {
  const st = {
    configurada: Boolean(cfg && cfg.url && cfg.chavePublica && cfg.email && cfg.senha),
    conectada: false,
    ultimaSincronizacao: null,
    ultimoErro: null,
    enviados: 0,
    recebidos: 0,
    pendentes: 0,
    arquivosPendentes: 0,
    backupsPendentes: 0,
  };
  let token = null, refresh = null, expira = 0, espera = 4000, timer = null, rodando = false;

  async function http(url, opt = {}, tempo = 20000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), tempo);
    try { return await fetch(url, { ...opt, signal: ctl.signal }); }
    finally { clearTimeout(t); }
  }

  async function entrar() {
    if (token && Date.now() < expira - 60000) return token;
    const usarRefresh = Boolean(refresh);
    const r = await http(`${cfg.url}/auth/v1/token?grant_type=${usarRefresh ? "refresh_token" : "password"}`, {
      method: "POST",
      headers: { apikey: cfg.chavePublica, "Content-Type": "application/json" },
      body: JSON.stringify(usarRefresh ? { refresh_token: refresh } : { email: cfg.email, password: cfg.senha }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) {
      refresh = null; token = null;
      throw new Error(d.error_description || d.msg || `login na nuvem falhou (${r.status})`);
    }
    token = d.access_token;
    refresh = d.refresh_token || null;
    expira = Date.now() + Number(d.expires_in || 3600) * 1000;
    return token;
  }

  async function rpc(nome, corpo) {
    const tk = await entrar();
    const r = await http(`${cfg.url}/rest/v1/rpc/${nome}`, {
      method: "POST",
      headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    });
    const txt = await r.text();
    if (r.status === 401) { token = null; }
    if (!r.ok) {
      let m = txt;
      try { const j = JSON.parse(txt); m = j.message || j.hint || txt; } catch {}
      throw new Error(`${nome}: ${m}`);
    }
    return txt ? JSON.parse(txt) : null;
  }

  async function subirArquivo(caminho, corpo, tipo) {
    const tk = await entrar();
    const r = await http(`${cfg.url}/storage/v1/object/${BUCKET}/${caminho}`, {
      method: "POST",
      headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}`, "Content-Type": tipo || "application/octet-stream", "x-upsert": "true" },
      body: corpo,
    }, 120000);
    if (!r.ok) throw new Error(`envio de arquivo falhou (${r.status}): ${(await r.text()).slice(0, 200)}`);
  }

  async function baixarArquivo(caminho) {
    const tk = await entrar();
    const r = await http(`${cfg.url}/storage/v1/object/authenticated/${BUCKET}/${caminho}`, {
      headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}` },
    }, 120000);
    if (!r.ok) return null;
    return { tipo: r.headers.get("content-type"), corpo: Buffer.from(await r.arrayBuffer()) };
  }

  async function empurrar() {
    for (let volta = 0; volta < 50; volta++) {
      const lote = store.pegarSujos(200);
      if (!lote.length) break;
      await rpc("escuna_merge", { p_docs: lote.map(({ col, id, f, del }) => ({ col, id, f, del })) });
      store.marcarEnviados(lote);
      st.enviados += lote.length;
    }
  }

  async function puxar() {
    for (let volta = 0; volta < 50; volta++) {
      const desde = Number(store.meta.get("nuvem_seq", "0"));
      // Relê um pouco para trás: nunca perde algo gravado ao mesmo tempo na nuvem.
      const linhas = await rpc("escuna_pull", { p_since: Math.max(0, desde - 200), p_limit: 1000 });
      if (!linhas || !linhas.length) break;
      const cols = store.unirRemotos(linhas);
      const max = linhas.reduce((m, l) => Math.max(m, Number(l.seq)), desde);
      st.recebidos += linhas.length;
      if (cols.length) aoMudar(cols);
      if (max <= desde) break;
      store.meta.set("nuvem_seq", max);
      if (linhas.length < 1000) break;
    }
  }

  async function subirPendentes() {
    const arqs = store.db.prepare("SELECT id, tipo FROM arquivos WHERE na_nuvem = 0 LIMIT 20").all();
    for (const a of arqs) {
      const p = path.join(pastaArquivos, a.id);
      if (fs.existsSync(p)) await subirArquivo(`blobs/${a.id}`, fs.readFileSync(p), a.tipo);
      store.db.prepare("UPDATE arquivos SET na_nuvem = 1 WHERE id = ?").run(a.id);
    }
    const bks = store.db.prepare("SELECT nome FROM backups WHERE na_nuvem = 0 ORDER BY nome LIMIT 10").all();
    for (const b of bks) {
      const p = path.join(pastaBackups, b.nome);
      if (fs.existsSync(p)) {
        const [dia] = b.nome.split("_");
        await subirArquivo(`backups/barco/${dia}/${b.nome}`, fs.readFileSync(p), "application/json");
      }
      store.db.prepare("UPDATE backups SET na_nuvem = 1 WHERE nome = ?").run(b.nome);
    }
  }

  function contar() {
    st.pendentes = store.contarSujos();
    st.arquivosPendentes = Number(store.db.prepare("SELECT COUNT(*) AS n FROM arquivos WHERE na_nuvem = 0").get().n);
    st.backupsPendentes = Number(store.db.prepare("SELECT COUNT(*) AS n FROM backups WHERE na_nuvem = 0").get().n);
  }

  async function rodada() {
    if (!st.configurada || rodando) return;
    rodando = true;
    try {
      await empurrar();
      await puxar();
      await subirPendentes();
      st.conectada = true;
      st.ultimoErro = null;
      st.ultimaSincronizacao = new Date().toISOString();
      espera = 4000;
    } catch (e) {
      const bruto = (e && e.message) || String(e);
      const msg = e && e.name === "AbortError" ? "a internet não respondeu a tempo"
        : /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|network/i.test(bruto) ? "sem internet (Starlink sem sinal ou desligada)"
        : bruto;
      if (st.conectada || st.ultimoErro !== msg) log("Nuvem: " + msg);
      st.conectada = false;
      st.ultimoErro = msg;
      espera = Math.min(60000, Math.round(espera * 1.6));
    } finally {
      contar();
      rodando = false;
    }
  }

  function agendar() {
    clearTimeout(timer);
    timer = setTimeout(async () => { await rodada(); agendar(); }, espera);
  }

  function iniciar() {
    contar();
    if (!st.configurada) { log("Nuvem: não configurada (o sistema funciona só no barco). Veja LEIA-ME.md"); return; }
    log("Nuvem: configurada, sincronizando pela internet quando houver sinal.");
    setTimeout(rodada, 500);
    agendar();
  }

  // Chamado quando alguém grava algo no barco: sobe logo, sem esperar a próxima volta.
  let cutucada = null;
  function cutucar() {
    if (!st.configurada) return;
    clearTimeout(cutucada);
    cutucada = setTimeout(() => { if (st.conectada) rodada(); }, 800);
  }

  return { iniciar, cutucar, status: () => { contar(); return { ...st }; }, baixarArquivo, rodada };
}

module.exports = { criarNuvem };
