// Banco local da escuna (SQLite embutido no Node, sem instalar nada).
//
// Cada documento é guardado campo a campo, cada campo com a hora em que foi
// gravado. Quando duas cópias (barco e nuvem) se encontram, para cada campo
// vence a gravação mais recente. Assim um voucher lançado em terra e uma
// comanda fechada no barco ao mesmo tempo nunca apagam um ao outro.
//
//   f   = { campo: [hora, valor] }  ou  { campo: [hora] } para campo apagado
//   del = hora do último "apagar documento" / "substituir documento inteiro"
//
// Um campo só vale se a hora dele for maior que del.

"use strict";
const { DatabaseSync } = require("node:sqlite");
const fs = require("fs");
const path = require("path");

const NOME_OK = /^[A-Za-z0-9_]{1,64}$/;
const ID_OK = /^[A-Za-z0-9_\-.:@]{1,200}$/;

function abrir(pasta) {
  fs.mkdirSync(pasta, { recursive: true });
  const db = new DatabaseSync(path.join(pasta, "escuna.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS docs (
      col   TEXT NOT NULL,
      id    TEXT NOT NULL,
      f     TEXT NOT NULL DEFAULT '{}',
      del   INTEGER NOT NULL DEFAULT 0,
      data  TEXT,
      lseq  INTEGER NOT NULL DEFAULT 0,
      sujo  INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (col, id)
    );
    CREATE INDEX IF NOT EXISTS docs_lseq ON docs(lseq);
    CREATE INDEX IF NOT EXISTS docs_sujo ON docs(sujo) WHERE sujo = 1;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS ops_aplicadas (id TEXT PRIMARY KEY, ts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS aparelhos (
      id TEXT PRIMARY KEY, nome TEXT NOT NULL, token TEXT NOT NULL,
      dono INTEGER NOT NULL DEFAULT 0, criado INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS arquivos (
      id TEXT PRIMARY KEY, tipo TEXT, nome TEXT, tamanho INTEGER,
      na_nuvem INTEGER NOT NULL DEFAULT 0, criado INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS backups (
      nome TEXT PRIMARY KEY, na_nuvem INTEGER NOT NULL DEFAULT 0, criado INTEGER NOT NULL
    );
  `);

  const q = {
    getMeta: db.prepare("SELECT v FROM meta WHERE k = ?"),
    setMeta: db.prepare("INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
    getDoc: db.prepare("SELECT f, del, data, lseq, sujo FROM docs WHERE col = ? AND id = ?"),
    putDoc: db.prepare(`INSERT INTO docs(col, id, f, del, data, lseq, sujo) VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(col, id) DO UPDATE SET f = excluded.f, del = excluded.del, data = excluded.data,
      lseq = excluded.lseq, sujo = excluded.sujo`),
    opVista: db.prepare("SELECT 1 FROM ops_aplicadas WHERE id = ?"),
    opMarca: db.prepare("INSERT OR IGNORE INTO ops_aplicadas(id, ts) VALUES(?, ?)"),
    opLimpa: db.prepare("DELETE FROM ops_aplicadas WHERE ts < ?"),
  };

  const meta = {
    get(k, padrao = null) { const r = q.getMeta.get(k); return r ? r.v : padrao; },
    set(k, v) { q.setMeta.run(k, String(v)); },
  };

  // Relógio: microssegundos, sempre crescente, mesmo se o relógio do PC voltar.
  let ultimo = Number(meta.get("relogio", "0"));
  function agora() {
    const t = Date.now() * 1000;
    ultimo = t > ultimo ? t : ultimo + 1;
    return ultimo;
  }
  let lseq = Number(db.prepare("SELECT COALESCE(MAX(lseq), 0) AS m FROM docs").get().m);

  function resolver(f, del) {
    const vivo = {};
    let algum = false;
    for (const k of Object.keys(f)) {
      const c = f[k];
      if (c[0] > del && c.length === 2) { vivo[k] = c[1]; algum = true; }
    }
    if (!algum && del > 0) return null;
    return vivo;
  }

  function podar(f, del) {
    const out = {};
    for (const k of Object.keys(f)) if (f[k][0] > del) out[k] = f[k];
    return out;
  }

  function lerLinha(col, id) {
    const r = q.getDoc.get(col, id);
    if (!r) return { f: {}, del: 0, data: null, existe: false };
    return { f: JSON.parse(r.f), del: Number(r.del), data: r.data ? JSON.parse(r.data) : null, existe: true };
  }

  function gravar(col, id, f, del, sujo) {
    f = podar(f, del);
    const data = resolver(f, del);
    lseq += 1;
    q.putDoc.run(col, id, JSON.stringify(f), del, data ? JSON.stringify(data) : null, lseq, sujo ? 1 : 0);
    return data;
  }

  // Une duas versões de um documento (campo a campo, vence a mais recente).
  function unir(a, b) {
    const del = Math.max(a.del || 0, b.del || 0);
    const f = { ...a.f };
    let mudou = (b.del || 0) > (a.del || 0);
    for (const k of Object.keys(b.f || {})) {
      const nb = b.f[k], na = f[k];
      if (!na || nb[0] > na[0]) { f[k] = nb; mudou = true; }
    }
    return { f: podar(f, del), del, mudou };
  }

  function validar(col, id) {
    if (!NOME_OK.test(col)) throw Object.assign(new Error("coleção inválida"), { status: 400 });
    if (!ID_OK.test(id)) throw Object.assign(new Error("id inválido"), { status: 400 });
  }

  // Grava uma operação que veio de um aparelho do barco.
  //   op = { col, id, tipo: 'set' | 'update' | 'delete', dados }
  function aplicarOp(op, t) {
    validar(op.col, op.id);
    const atual = lerLinha(op.col, op.id);
    let f = atual.f, del = atual.del;
    if (op.tipo === "delete") {
      del = Math.max(del, t);
    } else if (op.tipo === "set" || op.tipo === "update") {
      const dados = op.dados && typeof op.dados === "object" ? op.dados : {};
      if (op.tipo === "set") del = Math.max(del, t - 1);
      f = { ...f };
      for (const k of Object.keys(dados)) {
        if (!NOME_OK.test(k)) throw Object.assign(new Error("campo inválido: " + k), { status: 400 });
        f[k] = dados[k] === undefined ? [t] : [t, dados[k]];
      }
    } else {
      throw Object.assign(new Error("operação inválida"), { status: 400 });
    }
    return gravar(op.col, op.id, f, del, true);
  }

  // Grava um lote de operações de uma vez (tudo ou nada).
  // Cada operação tem um id único: se o celular reenviar, não aplica duas vezes.
  function aplicarLote(ops) {
    const cols = new Set();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const op of ops) {
        if (op.opId && q.opVista.get(op.opId)) continue;
        aplicarOp(op, agora());
        if (op.opId) q.opMarca.run(op.opId, Date.now());
        cols.add(op.col);
      }
      meta.set("relogio", ultimo);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return [...cols];
  }

  // Une documentos que vieram da nuvem. Retorna as coleções que mudaram.
  function unirRemotos(lista) {
    const cols = new Set();
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of lista) {
        if (!NOME_OK.test(r.col) || !ID_OK.test(r.id)) continue;
        const atual = lerLinha(r.col, r.id);
        const remoto = { f: r.f || {}, del: Number(r.del || 0) };
        const u = unir(atual, remoto);
        if (!u.mudou && atual.existe) continue;
        // Continua "sujo" (precisa subir) se o local tinha algo mais novo que a nuvem.
        const localMaisNovo = unir(remoto, atual).mudou;
        const sujoAntes = atual.existe && q.getDoc.get(r.col, r.id).sujo === 1;
        gravar(r.col, r.id, u.f, u.del, localMaisNovo || sujoAntes);
        cols.add(r.col);
        // Relógio local nunca fica atrás do que já foi visto.
        for (const c of Object.values(u.f)) if (c[0] > ultimo) ultimo = c[0];
        if (u.del > ultimo) ultimo = u.del;
      }
      meta.set("relogio", ultimo);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return [...cols];
  }

  function pegarSujos(limite) {
    return db.prepare("SELECT col, id, f, del, lseq FROM docs WHERE sujo = 1 ORDER BY lseq LIMIT ?")
      .all(limite)
      .map(r => ({ col: r.col, id: r.id, f: JSON.parse(r.f), del: Number(r.del), lseq: Number(r.lseq) }));
  }

  const limpaSujo = db.prepare("UPDATE docs SET sujo = 0 WHERE col = ? AND id = ? AND lseq = ?");
  function marcarEnviados(lista) {
    db.exec("BEGIN");
    try { for (const r of lista) limpaSujo.run(r.col, r.id, r.lseq); db.exec("COMMIT"); }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  }

  // Consulta no formato que o sistema usa: where('data','>=',x), orderBy, limit.
  function consultar(col, filtros = [], ordem = null, limite = null) {
    if (!NOME_OK.test(col)) throw Object.assign(new Error("coleção inválida"), { status: 400 });
    const sqlW = ["col = ?", "data IS NOT NULL"], args = [col];
    for (const [campo, opr, valor] of filtros || []) {
      if (!NOME_OK.test(campo)) throw Object.assign(new Error("campo inválido"), { status: 400 });
      const o = { "==": "=", "<": "<", "<=": "<=", ">": ">", ">=": ">=", "!=": "!=" }[opr];
      if (!o) throw Object.assign(new Error("filtro não suportado: " + opr), { status: 400 });
      sqlW.push(`json_extract(data, '$.${campo}') ${o} ?`);
      args.push(typeof valor === "boolean" ? (valor ? 1 : 0) : valor);
    }
    let sql = `SELECT id, data FROM docs WHERE ${sqlW.join(" AND ")}`;
    if (ordem && ordem[0]) {
      if (!NOME_OK.test(ordem[0])) throw Object.assign(new Error("campo inválido"), { status: 400 });
      sql += ` ORDER BY json_extract(data, '$.${ordem[0]}') ${ordem[1] === "desc" ? "DESC" : "ASC"}, id`;
    } else {
      sql += " ORDER BY id";
    }
    if (limite) { sql += " LIMIT ?"; args.push(Math.max(1, Math.min(100000, Number(limite) | 0))); }
    return db.prepare(sql).all(...args).map(r => ({ id: r.id, data: JSON.parse(r.data) }));
  }

  // O mesmo filtro do banco, para dados que já estão na memória.
  function confere(d, filtros) {
    return filtros.every(([campo, opr, v]) => {
      const x = d[campo];
      if (opr === "==") return x === v;
      if (opr === "!=") return x != null && x !== v;
      if (x == null || v == null || typeof x !== typeof v) return false;
      return opr === "<" ? x < v : opr === "<=" ? x <= v : opr === ">" ? x > v : opr === ">=" ? x >= v : false;
    });
  }

  function lerDoc(col, id) {
    validar(col, id);
    return lerLinha(col, id).data;
  }

  function colecoes() {
    return db.prepare("SELECT DISTINCT col FROM docs ORDER BY col").all().map(r => r.col);
  }

  function exportarTudo() {
    const out = {};
    for (const c of colecoes()) out[c] = consultar(c).map(d => ({ id: d.id, ...d.data }));
    return out;
  }

  function limparOpsAntigas() {
    q.opLimpa.run(Date.now() - 7 * 24 * 3600 * 1000);
  }

  return {
    db, meta, agora, confere, aplicarLote, unirRemotos, pegarSujos, marcarEnviados,
    consultar, lerDoc, colecoes, exportarTudo, limparOpsAntigas,
    get lseq() { return lseq; },
    contarSujos: () => Number(db.prepare("SELECT COUNT(*) AS n FROM docs WHERE sujo = 1").get().n),
  };
}

module.exports = { abrir };
