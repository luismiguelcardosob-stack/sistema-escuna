// Backup automático de 30 em 30 minutos.
//
// - Grava um arquivo .json completo no notebook (pasta dados/backups).
// - Marca para subir à nuvem; sobe assim que houver internet.
// - Guarda todos os backups dos últimos 3 dias e um por dia nos últimos 90 dias.

"use strict";
const fs = require("fs");
const path = require("path");

function doisDig(n) { return String(n).padStart(2, "0"); }

function criarBackup({ store, pasta, minutos = 30, log, aoCriar }) {
  fs.mkdirSync(pasta, { recursive: true });
  let ultimo = null;

  function nomeAgora() {
    const d = new Date();
    return `${d.getFullYear()}-${doisDig(d.getMonth() + 1)}-${doisDig(d.getDate())}_${doisDig(d.getHours())}-${doisDig(d.getMinutes())}.json`;
  }

  function fazer(motivo = "automático") {
    const nome = nomeAgora();
    const dados = {
      sistema: "Sistema da escuna",
      origem: "notebook do barco",
      motivo,
      geradoEm: new Date().toISOString(),
      dados: store.exportarTudo(),
    };
    const tmp = path.join(pasta, nome + ".tmp");
    fs.writeFileSync(tmp, JSON.stringify(dados));
    fs.renameSync(tmp, path.join(pasta, nome));
    store.db.prepare("INSERT OR REPLACE INTO backups(nome, na_nuvem, criado) VALUES(?, 0, ?)").run(nome, Date.now());
    ultimo = { nome, em: dados.geradoEm };
    limpar();
    if (aoCriar) aoCriar(nome);
    return nome;
  }

  function limpar() {
    const agora = Date.now();
    const arquivos = fs.readdirSync(pasta).filter(n => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.json$/.test(n)).sort();
    const porDia = new Map();
    for (const n of arquivos) porDia.set(n.slice(0, 10), n); // último de cada dia
    for (const n of arquivos) {
      const t = new Date(n.slice(0, 10) + "T12:00:00").getTime();
      const idadeDias = (agora - t) / 86400000;
      const manter = idadeDias <= 3 || (idadeDias <= 90 && porDia.get(n.slice(0, 10)) === n);
      if (!manter) {
        try { fs.unlinkSync(path.join(pasta, n)); } catch {}
        store.db.prepare("DELETE FROM backups WHERE nome = ?").run(n);
      }
    }
  }

  function iniciar() {
    // Primeiro backup um minuto depois de ligar, depois a cada 30 minutos.
    setTimeout(() => { try { fazer("ao ligar"); } catch (e) { log("Backup falhou: " + e.message); } }, 60000);
    setInterval(() => { try { fazer(); } catch (e) { log("Backup falhou: " + e.message); } }, minutos * 60000);
  }

  return { iniciar, fazer, ultimo: () => ultimo };
}

module.exports = { criarBackup };
