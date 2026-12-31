// Quem pode ver e gravar o quê, conforme a função de cada pessoa.
//
// A tela já esconde o que cada um não deve usar, mas tela dá para burlar.
// Estas regras valem no servidor. As mesmas regras estão em supabase.sql
// (funções escuna_vista e escuna_pode): mudou aqui, mude lá também.

"use strict";

const PAPEIS = new Set(["admin", "gerente", "caixa", "funcionario", "cozinha", "bar", "vendedor"]);

// O que cada função da equipe pode gravar.
const COPA = ["lancamentos", "saldo", "perdas"];
const CONVES = [...COPA, "passageiros", "reservas", "equipeDia", "apagados", "estobs", "checklist", "validades"];
const GRAVA = {
  cozinha: new Set(COPA),
  bar: new Set(COPA),
  funcionario: new Set(CONVES),
  caixa: new Set([...CONVES, "caixaDia", "fechamentos", "conferencia"]),
};
// O que cada função da equipe não pode nem ver (dinheiro da empresa, salários, senhas dos outros).
const NAO_VE = {
  caixa: new Set(["contas", "gastos", "acertos"]),
  funcionario: new Set(["contas", "gastos", "acertos", "conferencia"]),
  cozinha: new Set(["contas", "gastos", "acertos", "conferencia", "caixaDia", "funcionarios", "reservas", "apagados"]),
  bar: new Set(["contas", "gastos", "acertos", "conferencia", "caixaDia", "funcionarios", "reservas", "apagados"]),
};

const so = (d, campos) => { const o = {}; for (const k of campos) if (d[k] !== undefined) o[k] = d[k]; return o; };
const sem = (d, campos) => { const o = { ...d }; for (const k of campos) delete o[k]; return o; };

// O que a pessoa enxerga de um documento. null = nada.
// q = { id, papel, vendedorId }
function vista(q, col, id, d) {
  if (!d) return null;
  if (q.papel === "admin") return d;
  if (col === "acessos") return q.papel === "gerente" || id === q.id ? d : null;
  if (col === "trava") return id === q.id ? d : null;
  if (!PAPEIS.has(q.papel) || col === "auditoria") return null;
  if (q.papel === "gerente") return d;
  if (q.papel === "vendedor") {
    const meu = Boolean(q.vendedorId);
    if (col === "reservas") return meu && d.vendedorId === q.vendedorId ? d : { ...so(d, ["data", "barco", "pessoas", "status", "voucher"]), outro: true };
    if (col === "passageiros") return { ...so(d, ["data", "barco", "pessoas", "inteira", "meia", "cortesia", "free"]), ...(d.repasse ? { repasse: { para: d.repasse.para } } : {}), outro: true };
    if (col === "vendedores") return meu && id === q.vendedorId ? d : null;
    if (col === "config") return id === "geral" || id === "saida" ? d : null;
    if (col === "fechamentos") return so(d, ["data", "barco", "ts"]);
    return null;
  }
  if (col === "_dispositivos") return d;
  if (NAO_VE[q.papel].has(col)) return null;
  if (col === "fechamentos" && q.papel !== "caixa") return so(d, ["data", "barco", "ts", "porNome"]);
  if (col === "passageiros" && (q.papel === "cozinha" || q.papel === "bar")) return sem(d, ["telefone", "nsu", "comprovante"]);
  return d;
}

const ordena = o => (Array.isArray(o) ? o.map(ordena) : o && typeof o === "object" ? Object.fromEntries(Object.keys(o).sort().map(k => [k, ordena(o[k])])) : o);
const mesmo = (a, b) => JSON.stringify(ordena(a)) === JSON.stringify(ordena(b));

// true = grava · false = recusa · null = ignora em silêncio (já estava gravado)
function pode(q, op, antes, hoje) {
  const { col, id, tipo } = op, d = op.dados || {};
  if (col === "auditoria") return tipo !== "set" ? false : antes ? null : true; // só acrescenta, nem o dono apaga
  if (q.papel === "admin") return true;
  if (col === "trava" || col === "_dispositivos") return id === q.id && tipo !== "delete";
  if (col === "acessos") {
    return id === q.id && tipo === "set" && d.papel === "pendente" && Object.keys(d).every(k => k === "papel" || k === "ts") &&
      (!antes || !antes.papel || antes.papel === "pendente");
  }
  if (!PAPEIS.has(q.papel)) return false;
  if (q.papel === "gerente") return !(col === "config" && id === "seg");
  if (q.papel === "vendedor") {
    if (col !== "reservas" || tipo === "delete" || !q.vendedorId) return false;
    // Só lança voucher novo. Mudar ou cancelar pede a senha master, então é com a escuna.
    if (antes) return mesmo(antes, d) ? null : false;
    if (tipo !== "set" || d.vendedorId !== q.vendedorId || d.status !== "reservado") return false;
    if (["repasse", "veio", "trocou", "passageiroId", "presente"].some(k => d[k] != null)) return false;
    return /^\d{4}-\d{2}-\d{2}$/.test(d.data || "") && d.data >= hoje && ["gancho", "caminante"].includes(d.barco) &&
      typeof d.pessoas === "number" && d.pessoas >= 1 && d.pessoas <= 300;
  }
  if (col === "vendedores") return q.papel === "caixa" && tipo === "set" && !antes; // agente novo digitado no voucher
  if (col === "remessas") { // da casa para o barco: a equipe só confirma a chegada, uma vez
    if (tipo !== "update" || !antes || d.st !== "chegou") return false;
    if (antes.st === "chegou") return null; // outra pessoa confirmou antes
    return antes.st === "caminho" && Object.keys(d).every(k => ["st", "chegou", "cPor", "cNome", "cTs"].includes(k)) &&
      typeof d.chegou === "number" && d.chegou >= 0 && d.chegou <= Number(antes.qtd);
  }
  if (!GRAVA[q.papel].has(col)) return false;
  if (tipo === "delete") return q.papel === "caixa" || ["checklist", "validades"].includes(col);
  return true;
}

module.exports = { PAPEIS, vista, pode };
