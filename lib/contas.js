// Contas individuais do barco: e-mail + senha de cada pessoa.
//
// - Senha guardada só como hash (scrypt) com sal próprio; nunca em texto.
// - Cada entrada gera uma sessão com token aleatório (vale 90 dias).
// - Errar a senha várias vezes bloqueia por um tempo (por e-mail e por aparelho).
// - Quem se cadastra com o PIN do administrador vira dono; os outros ficam
//   "aguardando liberação" até o dono escolher a função de cada um.

"use strict";
const crypto = require("crypto");

const EMAIL_OK = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const SESSAO_DIAS = 90;
const TENTATIVAS = 5;          // erros seguidos antes de bloquear
const BLOQUEIO_MIN = 15;       // minutos bloqueado
const CADASTROS_HORA = 10;     // contas novas por aparelho em 1 hora

function erro(msg, status = 400) { return Object.assign(new Error(msg), { status }); }
const norm = e => String(e || "").trim().toLowerCase();
const novoToken = () => crypto.randomBytes(32).toString("base64url");
const novoId = () => crypto.randomBytes(15).toString("base64url").replace(/[-_]/g, "x");

function hashSenha(senha, sal) {
  return crypto.scryptSync(String(senha), sal, 64, { N: 16384, r: 8, p: 1 });
}

function criarContas(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS contas (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, nome TEXT NOT NULL,
      sal TEXT NOT NULL, hash TEXT NOT NULL, dono INTEGER NOT NULL DEFAULT 0,
      criado INTEGER NOT NULL, ultimo_acesso INTEGER
    );
    CREATE TABLE IF NOT EXISTS sessoes (
      token TEXT PRIMARY KEY, conta_id TEXT NOT NULL REFERENCES contas(id) ON DELETE CASCADE,
      criado INTEGER NOT NULL, expira INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tentativas (
      chave TEXT PRIMARY KEY, erros INTEGER NOT NULL, ate INTEGER NOT NULL DEFAULT 0, ultimo INTEGER NOT NULL
    );
  `);

  const q = {
    porEmail: db.prepare("SELECT * FROM contas WHERE email = ?"),
    porId: db.prepare("SELECT * FROM contas WHERE id = ?"),
    inserir: db.prepare("INSERT INTO contas(id, email, nome, sal, hash, dono, criado) VALUES(?, ?, ?, ?, ?, ?, ?)"),
    sessao: db.prepare("SELECT s.conta_id, s.expira FROM sessoes s WHERE s.token = ?"),
    novaSessao: db.prepare("INSERT INTO sessoes(token, conta_id, criado, expira) VALUES(?, ?, ?, ?)"),
    apagaSessao: db.prepare("DELETE FROM sessoes WHERE token = ?"),
    apagaSessoesDe: db.prepare("DELETE FROM sessoes WHERE conta_id = ?"),
    apagaOutras: db.prepare("DELETE FROM sessoes WHERE conta_id = ? AND token <> ?"),
    limpaSessoes: db.prepare("DELETE FROM sessoes WHERE expira < ?"),
    acesso: db.prepare("UPDATE contas SET ultimo_acesso = ? WHERE id = ?"),
    getTent: db.prepare("SELECT erros, ate FROM tentativas WHERE chave = ?"),
    putTent: db.prepare(`INSERT INTO tentativas(chave, erros, ate, ultimo) VALUES(?, ?, ?, ?)
      ON CONFLICT(chave) DO UPDATE SET erros = excluded.erros, ate = excluded.ate, ultimo = excluded.ultimo`),
    delTent: db.prepare("DELETE FROM tentativas WHERE chave = ?"),
    limpaTent: db.prepare("DELETE FROM tentativas WHERE ultimo < ?"),
    trocaSenha: db.prepare("UPDATE contas SET sal = ?, hash = ? WHERE id = ?"),
    total: db.prepare("SELECT COUNT(*) AS n FROM contas"),
  };

  const cadastros = new Map();
  function conferirBloqueio(chaves) {
    const agora = Date.now();
    for (const k of chaves) {
      const t = q.getTent.get(k);
      if (t && t.ate > agora) {
        const min = Math.max(1, Math.ceil((t.ate - agora) / 60000));
        throw erro(`Muitas tentativas erradas. Tente de novo em ${min} min.`, 429);
      }
    }
  }
  function registrarErro(chaves) {
    const agora = Date.now();
    for (const k of chaves) {
      const t = q.getTent.get(k);
      const erros = (t && t.ate <= agora && t.ate > 0 ? 0 : (t ? t.erros : 0)) + 1;
      const ate = erros >= TENTATIVAS ? agora + BLOQUEIO_MIN * 60000 : 0;
      q.putTent.run(k, erros >= TENTATIVAS ? 0 : erros, ate, agora);
    }
  }
  function zerarErros(chaves) { for (const k of chaves) q.delTent.run(k); }

  function abrirSessao(conta) {
    const token = novoToken(), agora = Date.now();
    q.novaSessao.run(token, conta.id, agora, agora + SESSAO_DIAS * 86400000);
    q.acesso.run(agora, conta.id);
    return { id: conta.id, token, nome: conta.nome, email: conta.email, dono: conta.dono === 1 };
  }

  function validarSenha(senha) {
    const s = String(senha || "");
    if (s.length < 8) throw erro("A senha precisa ter pelo menos 8 caracteres.");
    if (s.length > 200) throw erro("Senha grande demais.");
    return s;
  }

  return {
    // Cria a conta. Com o PIN certo do administrador, vira dono.
    registrar({ nome, email, senha, pin }, { pinAdmin, ip }) {
      const chaves = ["ip:" + ip];
      conferirBloqueio(chaves);
      const hora = Date.now() - 3600000, novos = (cadastros.get(ip) || []).filter(t => t > hora);
      if (novos.length >= CADASTROS_HORA) throw erro("Muitos cadastros deste aparelho. Tente de novo mais tarde.", 429);
      nome = String(nome || "").trim().slice(0, 60);
      email = norm(email);
      if (!nome) throw erro("Digite seu nome.");
      if (!EMAIL_OK.test(email)) throw erro("E-mail inválido.");
      validarSenha(senha);
      let dono = 0;
      if (pin != null && String(pin).trim() !== "") {
        const a = Buffer.from(String(pin).trim()), b = Buffer.from(String(pinAdmin));
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { registrarErro(chaves); throw erro("PIN do administrador errado.", 403); }
        dono = 1;
      }
      if (q.porEmail.get(email)) throw erro("Já existe uma conta com este e-mail. Use Entrar.", 409);
      cadastros.set(ip, [...novos, Date.now()]);
      const sal = crypto.randomBytes(16).toString("hex");
      const conta = { id: novoId(), email, nome, dono };
      q.inserir.run(conta.id, email, nome, sal, hashSenha(senha, sal).toString("hex"), dono, Date.now());
      return abrirSessao(conta);
    },

    entrar({ email, senha }, { ip }) {
      email = norm(email);
      const chaves = ["ip:" + ip, "em:" + email];
      conferirBloqueio(chaves);
      const c = q.porEmail.get(email);
      // Gasta o mesmo tempo mesmo se o e-mail não existe (não revela quem tem conta).
      const sal = c ? c.sal : "00000000000000000000000000000000";
      const calc = hashSenha(String(senha || ""), sal);
      const esperado = c ? Buffer.from(c.hash, "hex") : Buffer.alloc(64);
      const ok = c && crypto.timingSafeEqual(calc, esperado);
      if (!ok) { registrarErro(chaves); throw erro("E-mail ou senha errados.", 401); }
      zerarErros(chaves);
      return abrirSessao(c);
    },

    // Dono entra de novo com o PIN (esqueceu a senha do e-mail dele): não existe; use redefinir-senha.js.

    sessao(token) {
      if (!token) return null;
      const s = q.sessao.get(String(token));
      if (!s || s.expira < Date.now()) return null;
      const c = q.porId.get(s.conta_id);
      return c ? { id: c.id, nome: c.nome, email: c.email, dono: c.dono === 1 } : null;
    },

    sair(token) { q.apagaSessao.run(String(token || "")); },

    trocarSenha(id, { atual, nova }, { ip, token }) {
      const chaves = ["ip:" + ip, "id:" + id];
      conferirBloqueio(chaves);
      const c = q.porId.get(id);
      if (!c) throw erro("Conta não encontrada.", 404);
      const ok = crypto.timingSafeEqual(hashSenha(String(atual || ""), c.sal), Buffer.from(c.hash, "hex"));
      if (!ok) { registrarErro(chaves); throw erro("A senha atual está errada.", 403); }
      validarSenha(nova);
      zerarErros(chaves);
      const sal = crypto.randomBytes(16).toString("hex");
      q.trocaSenha.run(sal, hashSenha(nova, sal).toString("hex"), id);
      q.apagaOutras.run(id, String(token || "")); // quem estava com a senha antiga sai
    },

    // Sai de todos os aparelhos (celular perdido ou roubado).
    sairDeTodos(id) { q.apagaSessoesDe.run(id); },

    // Usado pela ferramenta de linha de comando (esqueci a senha).
    redefinirSenha(email, nova) {
      const c = q.porEmail.get(norm(email));
      if (!c) throw erro("Não existe conta com esse e-mail.", 404);
      validarSenha(nova);
      const sal = crypto.randomBytes(16).toString("hex");
      q.trocaSenha.run(sal, hashSenha(nova, sal).toString("hex"), c.id);
      q.apagaSessoesDe.run(c.id);
      return c;
    },

    total: () => Number(q.total.get().n),
    limpar() { q.limpaSessoes.run(Date.now()); q.limpaTent.run(Date.now() - 24 * 3600 * 1000); },
  };
}

module.exports = { criarContas };
