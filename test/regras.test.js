"use strict";
const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const { vista, pode } = require("../lib/regras");
const csp = require("../ferramentas/csp");

const agente = { id: "u1", papel: "vendedor", vendedorId: "v1" }, HOJE = "2026-12-30";
const minha = { nome: "Ana", telefone: "9", vendedorId: "v1", data: "2026-12-31", barco: "gancho", pessoas: 2, status: "reservado" };
const alheia = { ...minha, nome: "Bia", vendedorId: "v2" };
const op = (tipo, col, id, dados) => ({ tipo, col, id, dados });

test("agente vê só os vouchers dele e as vagas", () => {
  assert.equal(vista(agente, "reservas", "a", minha).nome, "Ana");
  const x = vista(agente, "reservas", "b", alheia);
  assert.equal(x.nome, undefined); assert.equal(x.telefone, undefined); assert.equal(x.pessoas, 2);
  for (const c of ["contas", "gastos", "estoque", "auditoria", "funcionarios"]) assert.equal(vista(agente, c, "x", { a: 1 }), null);
  assert.equal(vista(agente, "config", "seg", { h: 1 }), null);
});
test("agente só grava voucher dele, sem mexer no que já embarcou", () => {
  assert.equal(pode(agente, op("set", "reservas", "n", minha), null, HOJE), true);
  assert.equal(pode(agente, op("set", "reservas", "n", alheia), null, HOJE), false);
  assert.equal(pode(agente, op("update", "reservas", "b", { pessoas: 1 }), alheia, HOJE), false);
  assert.equal(pode(agente, op("update", "reservas", "a", { total: 0 }), minha, HOJE), false);
  assert.equal(pode(agente, op("set", "reservas", "a", { ...minha }), minha, HOJE), null); // reenvio do mesmo lançamento
  assert.equal(pode(agente, op("update", "reservas", "a", { veio: { pago: 9 } }), minha, HOJE), false);
  assert.equal(pode(agente, op("delete", "reservas", "a"), minha, HOJE), false);
  assert.equal(pode(agente, op("update", "acessos", "u1", { papel: "gerente" }), {}, HOJE), false);
});
test("auditoria só cresce, nem o dono apaga", () => {
  const dono = { id: "d", papel: "admin" };
  assert.equal(pode(dono, op("set", "auditoria", "x", {}), null, HOJE), true);
  assert.equal(pode(dono, op("delete", "auditoria", "x"), {}, HOJE), false);
  assert.equal(pode(dono, op("update", "auditoria", "x", {}), {}, HOJE), false);
  assert.equal(pode(dono, op("set", "auditoria", "x", {}), {}, HOJE), null);
});
test("equipe só confirma a chegada no barco, uma vez, sem mudar o que foi mandado", () => {
  const r = { estId: "s1", qtd: 4000, barco: "caminante", st: "caminho" }, ok = { st: "chegou", chegou: 3500, cNome: "Ana", cTs: 1 };
  for (const papel of ["cozinha", "bar", "funcionario", "caixa"]) {
    const q = { id: "e", papel };
    assert.equal(pode(q, op("update", "remessas", "r", ok), r, HOJE), true);
    assert.equal(pode(q, op("update", "remessas", "r", ok), { ...r, st: "chegou" }, HOJE), null);
    assert.equal(pode(q, op("update", "remessas", "r", ok), { ...r, st: "cancelada" }, HOJE), false);
    assert.equal(pode(q, op("update", "remessas", "r", { ...ok, chegou: 9000 }), r, HOJE), false);
    assert.equal(pode(q, op("update", "remessas", "r", { ...ok, qtd: 1 }), r, HOJE), false);
    assert.equal(pode(q, op("update", "remessas", "r", { dif: "voltou" }), r, HOJE), false);
    assert.equal(pode(q, op("set", "remessas", "n", r), null, HOJE), false);
    assert.equal(pode(q, op("delete", "remessas", "r"), r, HOJE), false);
  }
  assert.equal(pode({ id: "g", papel: "gerente" }, op("set", "remessas", "n", r), null, HOJE), true);
  assert.equal(vista(agente, "remessas", "r", r), null);
});
test("quem não foi liberado não vê nem grava nada", () => {
  const p = { id: "z", papel: "pendente" };
  assert.equal(vista(p, "passageiros", "x", minha), null);
  assert.equal(pode(p, op("set", "passageiros", "x", minha), null, HOJE), false);
  assert.equal(pode(p, op("set", "acessos", "z", { papel: "pendente", ts: 1 }), null, HOJE), true);
  assert.equal(pode(p, op("set", "acessos", "z", { papel: "gerente" }), null, HOJE), false);
  assert.equal(pode(p, op("set", "acessos", "z", { papel: "pendente" }), { papel: "bloqueado" }, HOJE), false);
});
test("a trava do navegador confere com as páginas (rode: node ferramentas/csp.js)", () => {
  for (const p of csp.PAGINAS) { const t = fs.readFileSync(path.join(csp.DOCS, p), "utf8"); assert.ok(csp.gerar(t) === t, p); }
});
