// Trava do navegador (Content-Security-Policy): a página só roda os programas dela mesma
// e só conversa com o próprio site e com a nuvem do sistema.
//
// Rode depois de mudar docs/index.html, docs/status.html ou docs/nuvem-config.js:
//   node ferramentas/csp.js            (o teste em test/ avisa se alguém esquecer)

"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const DOCS = path.join(__dirname, "..", "docs");
const PAGINAS = ["index.html", "status.html"];

function nuvem() {
  const m = fs.readFileSync(path.join(DOCS, "nuvem-config.js"), "utf8").match(/^\s*url:\s*["'](https?:\/\/[^"'/]+)/m);
  return m ? m[1] : "";
}
function gerar(html) {
  const semMeta = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n?/, "");
  const marcas = [...semMeta.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + crypto.createHash("sha256").update(m[1]).digest("base64") + "'");
  const u = nuvem();
  const regra = ["default-src 'none'", `script-src 'self' ${marcas.join(" ")}`, "style-src 'self' 'unsafe-inline'", "font-src 'self'", "img-src 'self' data: blob:",
    `connect-src 'self' blob: data:${u ? " " + u : ""}`, "worker-src 'self' blob:", "manifest-src 'self'", "base-uri 'none'", "form-action 'none'"].join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${regra}">\n`;
  return semMeta.replace(/<head>\n?/, x => "<head>" + meta);
}
module.exports = { gerar, PAGINAS, DOCS };
if (require.main === module) for (const p of PAGINAS) {
  const f = path.join(DOCS, p), a = fs.readFileSync(f, "utf8"), b = gerar(a);
  if (a !== b) fs.writeFileSync(f, b);
  console.log(p + (a === b ? ": já estava certo" : ": atualizado"));
}
