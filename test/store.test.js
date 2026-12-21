// Testes automáticos. Rodar com:  node --test
"use strict";
process.removeAllListeners("warning");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { abrir } = require("../lib/store");
const { criarContas } = require("../lib/contas");

const novaPasta = () => fs.mkdtempSync(path.join(os.tmpdir(), "escuna-"));

test("gravar, atualizar e apagar", () => {
  const s = abrir(novaPasta());
  s.aplicarLote([{ col: "reservas", id: "a", tipo: "set", dados: { nome: "Ana", pessoas: 2 } }]);
  s.aplicarLote([{ col: "reservas", id: "a", tipo: "update", dados: { pessoas: 3 } }]);
  assert.deepEqual(s.lerDoc("reservas", "a"), { nome: "Ana", pessoas: 3 });
  s.aplicarLote([{ col: "reservas", id: "a", tipo: "delete" }]);
  assert.equal(s.lerDoc("reservas", "a"), null);
});

test("set substitui o documento inteiro", () => {
  const s = abrir(novaPasta());
  s.aplicarLote([{ col: "c", id: "x", tipo: "set", dados: { a: 1, b: 2 } }]);
  s.aplicarLote([{ col: "c", id: "x", tipo: "set", dados: { a: 9 } }]);
  assert.deepEqual(s.lerDoc("c", "x"), { a: 9 });
});

test("a mesma operação reenviada não aplica duas vezes", () => {
  const s = abrir(novaPasta());
  const op = { opId: "op1", col: "lanc", id: "l1", tipo: "set", dados: { n: 1 } };
  s.aplicarLote([op]);
  s.aplicarLote([{ opId: "op2", col: "lanc", id: "l1", tipo: "update", dados: { n: 5 } }]);
  s.aplicarLote([op]); // celular reenviou depois de cair o Wi-Fi
  assert.equal(s.lerDoc("lanc", "l1").n, 5);
});

test("barco e terra mexem na mesma comanda sem apagar um ao outro", () => {
  const barco = abrir(novaPasta());
  barco.aplicarLote([{ col: "p", id: "1", tipo: "set", dados: { nome: "Cliente" } }]);
  const base = barco.pegarSujos(10)[0];
  const tBase = Math.max(...Object.values(base.f).map(c => c[0]));

  barco.aplicarLote([{ col: "p", id: "1", tipo: "update", dados: { paga: true } }]); // no barco, sem internet
  // em terra, ao mesmo tempo, outro campo (mais novo que a base):
  const remoto = { col: "p", id: "1", del: 0, f: { ...base.f, telefone: [tBase + 1, "2199"] } };
  barco.unirRemotos([remoto]);

  assert.deepEqual(barco.lerDoc("p", "1"), { nome: "Cliente", paga: true, telefone: "2199" });
  assert.equal(barco.contarSujos(), 1, "a mudança do barco ainda precisa subir");
});

test("no mesmo campo vence a gravação mais recente", () => {
  const s = abrir(novaPasta());
  s.aplicarLote([{ col: "p", id: "1", tipo: "set", dados: { status: "novo" } }]);
  const velho = { col: "p", id: "1", del: 0, f: { status: [1, "muito antigo"] } };
  s.unirRemotos([velho]);
  assert.equal(s.lerDoc("p", "1").status, "novo");
  const novo = { col: "p", id: "1", del: 0, f: { status: [Date.now() * 1000 + 9e9, "da nuvem"] } };
  s.unirRemotos([novo]);
  assert.equal(s.lerDoc("p", "1").status, "da nuvem");
});

test("apagar em um lado vale no outro, e regravar depois ressuscita", () => {
  const s = abrir(novaPasta());
  s.aplicarLote([{ col: "p", id: "1", tipo: "set", dados: { a: 1 } }]);
  s.unirRemotos([{ col: "p", id: "1", del: Date.now() * 1000 + 1e9, f: {} }]);
  assert.equal(s.lerDoc("p", "1"), null);
  s.aplicarLote([{ col: "p", id: "1", tipo: "set", dados: { b: 2 } }]);
  assert.deepEqual(s.lerDoc("p", "1"), { b: 2 });
});

test("consulta com filtros, ordem e limite", () => {
  const s = abrir(novaPasta());
  s.aplicarLote([
    { col: "r", id: "1", tipo: "set", dados: { data: "2026-12-20", n: 1 } },
    { col: "r", id: "2", tipo: "set", dados: { data: "2026-12-22", n: 2 } },
    { col: "r", id: "3", tipo: "set", dados: { data: "2026-12-25", n: 3 } },
  ]);
  const ids = x => x.map(d => d.id);
  assert.deepEqual(ids(s.consultar("r", [["data", ">=", "2026-12-21"], ["data", "<=", "2026-12-31"]], ["data", "desc"])), ["3", "2"]);
  assert.deepEqual(ids(s.consultar("r", [], ["n", "asc"], 1)), ["1"]);
});

test("nomes de coleção e campo perigosos são recusados", () => {
  const s = abrir(novaPasta());
  assert.throws(() => s.consultar("r'; drop table docs;--"));
  assert.throws(() => s.consultar("r", [["a') or 1=1 --", "==", "x"]]));
  assert.throws(() => s.aplicarLote([{ col: "ok", id: "1", tipo: "set", dados: { "x y": 1 } }]));
});

test("contas: criar, entrar, senha errada, bloqueio e troca de senha", () => {
  const s = abrir(novaPasta());
  const c = criarContas(s.db);
  const ctx = { ip: "1.1.1.1", pinAdmin: "123456" };
  const dono = c.registrar({ nome: "Luis", email: "Luis@Ex.com", senha: "senha-boa-1", pin: "123456" }, ctx);
  assert.equal(dono.dono, true);
  const func = c.registrar({ nome: "Maria", email: "maria@ex.com", senha: "outra-senha-1" }, ctx);
  assert.equal(func.dono, false);
  assert.throws(() => c.registrar({ nome: "X", email: "luis@ex.com", senha: "senha-boa-1" }, ctx), /Já existe/);
  assert.throws(() => c.registrar({ nome: "X", email: "x@ex.com", senha: "curta" }, ctx), /8 caracteres/);
  assert.throws(() => c.registrar({ nome: "X", email: "x@ex.com", senha: "senha-boa-1", pin: "000000" }, ctx), /PIN/);

  assert.equal(c.sessao(dono.token).email, "luis@ex.com");
  assert.equal(c.sessao("token-inventado"), null);
  assert.equal(c.entrar({ email: "LUIS@ex.com", senha: "senha-boa-1" }, ctx).nome, "Luis");

  for (let i = 0; i < 5; i++) assert.throws(() => c.entrar({ email: "maria@ex.com", senha: "errada" }, ctx), /errados/);
  assert.throws(() => c.entrar({ email: "maria@ex.com", senha: "outra-senha-1" }, ctx), /Muitas tentativas/, "bloqueia mesmo com a senha certa");

  c.trocarSenha(dono.id, { atual: "senha-boa-1", nova: "nova-senha-9" }, { ip: "2.2.2.2" });
  assert.throws(() => c.entrar({ email: "luis@ex.com", senha: "senha-boa-1" }, { ip: "2.2.2.2" }), /errados/);
  assert.equal(c.entrar({ email: "luis@ex.com", senha: "nova-senha-9" }, { ip: "2.2.2.2" }).id, dono.id);

  c.redefinirSenha("luis@ex.com", "senha-redefinida-1");
  assert.equal(c.sessao(dono.token), null, "redefinir derruba as sessões");
});

test("a senha não fica guardada em texto no banco", () => {
  const pasta = novaPasta();
  const s = abrir(pasta);
  criarContas(s.db).registrar({ nome: "A", email: "a@ex.com", senha: "segredo-que-nao-pode-vazar" }, { ip: "9.9.9.9", pinAdmin: "1" });
  s.db.close();
  const bytes = fs.readdirSync(pasta).filter(f => f.startsWith("escuna.db")).map(f => fs.readFileSync(path.join(pasta, f)).toString("latin1")).join("");
  assert.ok(!bytes.includes("segredo-que-nao-pode-vazar"));
});
