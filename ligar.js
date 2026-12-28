// Ponto de partida do notebook (o iniciar.bat chama este arquivo).
// Aplica a atualização que estiver pronta e liga o sistema.
"use strict";
process.env.ESCUNA_LIGAR = "1";
try {
  require("./lib/atualizar").criar({ raiz: __dirname, log: m => console.log(m) }).aplicar();
} catch (e) {
  console.log("Não consegui aplicar a atualização (" + e.message + "). Ligando assim mesmo.");
}
require("./server.js");
