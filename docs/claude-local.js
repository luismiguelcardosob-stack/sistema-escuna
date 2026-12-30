/* Sistema da escuna — camada que substitui o Claude fora do claude.ai.
 *
 * O sistema foi feito como artefato do Claude e usa window.claude.use('db'),
 * ('user'), ('assets'), ('downloads') e ('sample'). Este arquivo recria essas
 * peças para o sistema rodar:
 *
 *   MODO BARCO  — servido pelo notebook do barco (server.js). Funciona sem
 *                 internet. Tempo real entre os aparelhos pelo Wi-Fi.
 *   MODO TERRA  — aberto de casa/escritório (GitHub Pages). Fala direto com a
 *                 nuvem (Supabase). Vouchers lançados aqui descem para o barco
 *                 assim que a Starlink tiver sinal.
 *
 * Se o celular perder o Wi-Fi por um momento, o que for lançado fica guardado
 * no aparelho e é enviado sozinho quando a conexão voltar.
 */
(function () {
  "use strict";

  /* ================= 1. Senhas funcionando em http:// (sem cadeado) =================
     O navegador só libera crypto.subtle em https. No Wi-Fi do barco o endereço é
     http://192.168.x.x, então recriamos aqui o PBKDF2-SHA256 que as senhas usam. */
  // Ninguém pode pôr o sistema dentro de outro site (golpe de clique escondido).
  if (window.top !== window.self) { document.documentElement.innerHTML = ""; throw new Error("aberto dentro de outro site"); }

  (function polyfillSubtle() {
    if (window.crypto && window.crypto.subtle) return;
    const K = new Int32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
    const H0 = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const W = new Int32Array(64);
    function comp(h, w) {
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const t1 = (k + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
    // Hash de bytes continuando de um estado (prefixLen = bytes já processados antes).
    function hashFrom(state, bytes, prefixLen) {
      const h = Int32Array.from(state);
      const total = bytes.length + prefixLen;
      const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
      const buf = new Uint8Array(padLen);
      buf.set(bytes); buf[bytes.length] = 0x80;
      const bits = total * 8;
      buf[padLen - 4] = (bits >>> 24) & 255; buf[padLen - 3] = (bits >>> 16) & 255;
      buf[padLen - 2] = (bits >>> 8) & 255; buf[padLen - 1] = bits & 255;
      buf[padLen - 5] = Math.floor(bits / 2 ** 32) & 255;
      for (let o = 0; o < padLen; o += 64) {
        for (let i = 0; i < 16; i++) W[i] = (buf[o + i * 4] << 24) | (buf[o + i * 4 + 1] << 16) | (buf[o + i * 4 + 2] << 8) | buf[o + i * 4 + 3];
        comp(h, W);
      }
      return h;
    }
    const toBytes = h => { const o = new Uint8Array(32); for (let i = 0; i < 8; i++) { o[i * 4] = h[i] >>> 24; o[i * 4 + 1] = h[i] >>> 16; o[i * 4 + 2] = h[i] >>> 8; o[i * 4 + 3] = h[i]; } return o; };
    function pbkdf2(pass, salt, iter, bytesOut) {
      let key = pass;
      if (key.length > 64) key = toBytes(hashFrom(H0, key, 0));
      const ip = new Uint8Array(64).fill(0x36), op = new Uint8Array(64).fill(0x5c);
      for (let i = 0; i < key.length; i++) { ip[i] ^= key[i]; op[i] ^= key[i]; }
      // Estados depois do 1º bloco (chave XOR ipad / opad):
      const istate = Int32Array.from(H0), ostate = Int32Array.from(H0);
      for (let i = 0; i < 16; i++) W[i] = (ip[i * 4] << 24) | (ip[i * 4 + 1] << 16) | (ip[i * 4 + 2] << 8) | ip[i * 4 + 3];
      comp(istate, W);
      for (let i = 0; i < 16; i++) W[i] = (op[i * 4] << 24) | (op[i * 4 + 1] << 16) | (op[i * 4 + 2] << 8) | op[i * 4 + 3];
      comp(ostate, W);
      const out = new Uint8Array(bytesOut);
      const blk = new Int32Array(64);
      for (let bi = 1, pos = 0; pos < bytesOut; bi++) {
        const s = new Uint8Array(salt.length + 4); s.set(salt);
        s[salt.length] = bi >>> 24; s[salt.length + 1] = bi >>> 16; s[salt.length + 2] = bi >>> 8; s[salt.length + 3] = bi;
        let u = hashFrom(ostate, toBytes(hashFrom(istate, s, 64)), 64);
        const t = Int32Array.from(u);
        for (let j = 1; j < iter; j++) {
          // HMAC de 32 bytes: 1 bloco interno + 1 bloco externo.
          const hi = Int32Array.from(istate);
          for (let i = 0; i < 8; i++) blk[i] = u[i];
          blk[8] = 0x80000000 | 0; for (let i = 9; i < 15; i++) blk[i] = 0; blk[15] = (64 + 32) * 8;
          comp(hi, blk);
          const ho = Int32Array.from(ostate);
          for (let i = 0; i < 8; i++) blk[i] = hi[i];
          blk[8] = 0x80000000 | 0; for (let i = 9; i < 15; i++) blk[i] = 0; blk[15] = (64 + 32) * 8;
          comp(ho, blk);
          u = ho;
          for (let i = 0; i < 8; i++) t[i] ^= u[i];
        }
        const tb = toBytes(t);
        for (let i = 0; i < 32 && pos < bytesOut; i++) out[pos++] = tb[i];
      }
      return out;
    }
    const asBytes = x => x instanceof Uint8Array ? x : x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
    const subtle = {
      async importKey(fmt, raw, alg) {
        const nome = typeof alg === "string" ? alg : alg && alg.name;
        if (fmt !== "raw" || nome !== "PBKDF2") throw new Error("Não suportado sem https: " + nome);
        return { __pbkdf2: asBytes(raw).slice() };
      },
      async deriveBits(alg, key, bits) {
        const hash = typeof alg.hash === "string" ? alg.hash : alg.hash && alg.hash.name;
        if (alg.name !== "PBKDF2" || hash !== "SHA-256") throw new Error("Não suportado sem https");
        return pbkdf2(key.__pbkdf2, asBytes(alg.salt), alg.iterations, bits / 8).buffer;
      },
    };
    try { Object.defineProperty(window.crypto, "subtle", { value: subtle, configurable: true }); }
    catch (e) { console.warn("Não consegui instalar o PBKDF2 local", e); }
    window.__escunaPbkdf2 = pbkdf2; // usado nos testes
  })();

  (function polyfillClipboard() {
    if (navigator.clipboard && navigator.clipboard.writeText) return;
    const writeText = t => new Promise((ok, no) => {
      const ta = document.createElement("textarea");
      ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy") ? ok() : no(new Error("cópia recusada")); } catch (e) { no(e); }
      ta.remove();
    });
    try { Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true }); } catch (e) {}
  })();

  /* ================= 2. Utilidades ================= */
  const AZ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  function novoId(n = 20) {
    const b = new Uint8Array(n); crypto.getRandomValues(b);
    let s = ""; for (let i = 0; i < n; i++) s += AZ[b[i] % AZ.length];
    return s;
  }
  const ls = {
    get(k, p) { try { const v = localStorage.getItem(k); return v == null ? p : JSON.parse(v); } catch (e) { return p; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  };
  const limpo = o => JSON.parse(JSON.stringify(o === undefined ? null : o));
  function erroRede(e) { return Object.assign(new Error("sem conexão"), { rede: true, causa: e }); }
  async function comTempo(p, ms) {
    let t; const tempo = new Promise((_, no) => { t = setTimeout(() => no(erroRede("tempo esgotado")), ms); });
    try { return await Promise.race([p, tempo]); } finally { clearTimeout(t); }
  }

  /* ================= 3. Transporte: notebook do barco ================= */
  function transporteBarco() {
    let ap = ls.get("escuna_aparelho", null);
    const cab = () => ap ? { "x-escuna-aparelho": ap.id, "x-escuna-token": ap.token } : {};
    async function post(caminho, corpo, ms = 15000) {
      let r;
      try {
        r = await comTempo(fetch(caminho, { method: "POST", headers: { "Content-Type": "application/json", ...cab() }, body: JSON.stringify(corpo) }), ms);
      } catch (e) { throw e.rede ? e : erroRede(e); }
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) { ui.pedirLogin(); throw Object.assign(new Error("não identificado"), { code: "unauthenticated" }); }
      if (r.status === 403) throw Object.assign(new Error(d.erro || "sem permissão"), { code: d.codigo || "permission_denied" });
      if (r.status >= 500) throw erroRede(d.erro);
      if (!r.ok) throw Object.assign(new Error(d.erro || "erro"), { code: "invalid_argument" });
      return d;
    }
    return {
      modo: "barco",
      async entrar({ modo, nome, email, senha, pin }) {
        let r;
        try {
          r = await comTempo(fetch(modo === "criar" ? "/api/registrar" : "/api/entrar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ nome, email, senha, pin }) }), 15000);
        } catch (e) { throw new Error("Não consegui falar com o notebook do barco. Confira se você está no Wi-Fi do barco."); }
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.erro || "Não consegui entrar");
        ap = d; ls.set("escuna_aparelho", ap);
        return { id: d.id, name: d.nome, isOwner: d.dono };
      },
      async quemSou() {
        if (!ap) return null;
        try {
          const r = await comTempo(fetch("/api/eu", { headers: cab() }), 6000);
          if (r.status === 401) { ap = null; ls.del("escuna_aparelho"); return null; }
          const d = await r.json();
          ap = { ...ap, nome: d.nome, dono: d.dono }; ls.set("escuna_aparelho", ap);
        } catch (e) { /* sem conexão agora: usa o que está guardado no aparelho */ }
        return { id: ap.id, name: ap.nome, isOwner: Boolean(ap.dono) };
      },
      sair() { if (ap) fetch("/api/sair", { method: "POST", headers: cab() }).catch(() => {}); ap = null; ls.del("escuna_aparelho"); },
      trocarSenha: (atual, nova) => post("/api/trocar-senha", { atual, nova }),
      sairDeTodos: () => post("/api/sair-de-todos", {}),
      consultar: q => post("/api/consultar", { col: q.col, filtros: q.filtros, ordem: q.ordem, limite: q.limite }).then(d => d.docs),
      lerDoc: (col, id) => post("/api/consultar", { col, id }).then(d => (d.existe ? d.data : null)),
      gravar: ops => post("/api/gravar", { ops: ops.map(o => ({ opId: o.opId, col: o.col, id: o.id, tipo: o.tipo, dados: o.dados })) }),
      async enviarArquivo(file) {
        let r;
        try {
          r = await comTempo(fetch("/api/arquivo", { method: "POST", headers: { "Content-Type": file.type || "application/octet-stream", "x-nome": encodeURIComponent(file.name || ""), ...cab() }, body: file }), 120000);
        } catch (e) { throw Object.assign(new Error("sem conexão com o notebook"), { code: "unavailable" }); }
        const d = await r.json().catch(() => ({}));
        if (r.status === 403) throw Object.assign(new Error("sem acesso"), { code: "sem_permissao" });
        if (!r.ok) throw Object.assign(new Error(d.erro || "erro"), { code: "erro" });
        return d;
      },
      observar(aoMudar, aoReconectar, aoEstado) {
        let es = null, tentativa = 0, ultimoSinal = Date.now();
        const abrir = () => {
          if (!ap) { setTimeout(abrir, 2000); return; }
          if (es) { try { es.close(); } catch (e) {} }
          ultimoSinal = Date.now();
          es = new EventSource(`/api/eventos?a=${encodeURIComponent(ap.id)}&t=${encodeURIComponent(ap.token)}`);
          es.onmessage = ev => {
            ultimoSinal = Date.now();
            let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
            if (d.ola) { tentativa = 0; aoEstado(true); aoReconectar(); return; }
            if (d.ping) { aoEstado(true); return; }
            if (d.cols && d.cols.length) aoMudar(d.cols);
          };
          es.onerror = () => {
            aoEstado(false);
            if (es.readyState === EventSource.CLOSED) { es.close(); setTimeout(abrir, Math.min(10000, 1000 * ++tentativa)); }
          };
        };
        // Sem batimento há 25 s: conexão morta (Wi-Fi caiu sem avisar). Reconecta.
        setInterval(() => { if (Date.now() - ultimoSinal > 25000) { aoEstado(false); abrir(); } }, 5000);
        document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - ultimoSinal > 12000) abrir(); });
        abrir();
      },
      urlArquivo: async url => url,
    };
  }

  /* ================= 4. Transporte: nuvem (em terra) ================= */
  function transporteNuvem(cfg) {
    let ses = ls.get("escuna_nuvem_sessao", null);
    const base = cfg.url.replace(/\/$/, "");
    async function token() {
      if (!ses) { ui.pedirLogin(); throw Object.assign(new Error("faça login"), { code: "unauthenticated" }); }
      if (Date.now() > ses.expira - 60000) {
        const r = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: cfg.chavePublica, "Content-Type": "application/json" }, body: JSON.stringify({ refresh_token: ses.refresh }) }).catch(e => { throw erroRede(e); });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { ses = null; ls.del("escuna_nuvem_sessao"); ui.pedirLogin(); throw Object.assign(new Error("sessão expirou"), { code: "unauthenticated" }); }
        guardar(d);
      }
      return ses.token;
    }
    function guardar(d) {
      ses = { token: d.access_token, refresh: d.refresh_token, expira: Date.now() + Number(d.expires_in || 3600) * 1000, uid: d.user && d.user.id, email: d.user && d.user.email };
      ls.set("escuna_nuvem_sessao", ses);
    }
    async function rpc(nome, corpo, ms = 20000) {
      const tk = await token();
      let r;
      try {
        r = await comTempo(fetch(`${base}/rest/v1/rpc/${nome}`, { method: "POST", headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}`, "Content-Type": "application/json" }, body: JSON.stringify(corpo) }), ms);
      } catch (e) { throw e.rede ? e : erroRede(e); }
      const txt = await r.text();
      if (r.status === 401) { ses.expira = 0; throw erroRede("token"); }
      if (!r.ok) {
        let m = txt; try { m = JSON.parse(txt).message || m; } catch (e) {}
        if (r.status >= 500) throw erroRede(m);
        throw Object.assign(new Error(m), { code: /membro|permiss/i.test(m) ? "permission_denied" : "invalid_argument" });
      }
      return txt ? JSON.parse(txt) : null;
    }
    const cacheUrl = new Map();
    return {
      modo: "terra",
      async entrar({ email, senha }) {
        const r = await fetch(`${base}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: cfg.chavePublica, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: senha }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error_description || d.msg || "E-mail ou senha errados");
        guardar(d);
        const eu = await rpc("escuna_me", {});
        if (!eu) { this.sair(); throw new Error("Seu usuário ainda não foi liberado no sistema da escuna. Peça ao administrador."); }
        await rpc("escuna_apply", { p_ops: [{ col: "_dispositivos", id: eu.id, tipo: "set", dados: { nome: eu.nome, ts: Date.now() } }] }).catch(() => {});
        return { id: eu.id, name: eu.nome, isOwner: Boolean(eu.dono) };
      },
      async quemSou() {
        if (!ses) return null;
        try {
          const eu = await rpc("escuna_me", {});
          if (!eu) return null;
          ls.set("escuna_nuvem_eu", eu);
          return { id: eu.id, name: eu.nome, isOwner: Boolean(eu.dono) };
        } catch (e) {
          if (e.code === "unauthenticated") return null;
          const eu = ls.get("escuna_nuvem_eu", null);
          return eu ? { id: eu.id, name: eu.nome, isOwner: Boolean(eu.dono) } : null;
        }
      },
      criarAcesso: d => rpc("escuna_criar_acesso", { p_email: d.email, p_nome: d.nome, p_senha: d.senha, p_dono: Boolean(d.dono) }),
      sair() {
        if (ses) fetch(`${base}/auth/v1/logout?scope=local`, { method: "POST", keepalive: true, headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${ses.token}` } }).catch(() => {});
        ses = null; ls.del("escuna_nuvem_sessao"); ls.del("escuna_nuvem_eu");
      },
      async sairDeTodos() {
        const tk = await token();
        const r = await fetch(`${base}/auth/v1/logout?scope=global`, { method: "POST", headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}` } }).catch(() => null);
        if (!r || !r.ok) throw new Error("Não consegui agora. Confira a internet e tente de novo.");
      },
      async trocarSenha(atual, nova) {
        await token();
        const cab = { apikey: cfg.chavePublica, "Content-Type": "application/json" }, falha = () => { throw new Error("Sem internet. Tente de novo."); };
        const e = await fetch(`${base}/auth/v1/token?grant_type=password`, { method: "POST", headers: cab, body: JSON.stringify({ email: ses.email, password: atual }) }).catch(falha);
        const d = await e.json().catch(() => ({}));
        if (!e.ok) throw new Error(e.status === 429 ? "Muitas tentativas. Espere um pouco." : "A senha atual está errada.");
        guardar(d);
        const r = await fetch(`${base}/auth/v1/user`, { method: "PUT", headers: { ...cab, Authorization: `Bearer ${d.access_token}` }, body: JSON.stringify({ password: nova }) }).catch(falha);
        if (!r.ok) { const x = await r.json().catch(() => ({})); throw new Error(/same|different/i.test(x.msg || x.message || "") ? "A senha nova precisa ser diferente da atual." : "Não consegui trocar. Use uma senha mais forte."); }
        // os outros aparelhos precisam entrar de novo com a senha nova
        await fetch(`${base}/auth/v1/logout?scope=others`, { method: "POST", headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${d.access_token}` } }).catch(() => {});
      },
      copias: () => rpc("escuna_copias_lista", {}),
      copia: dia => rpc("escuna_copia", { p_dia: dia }, 60000),
      consultar: q => rpc("escuna_query", { p_col: q.col, p_where: q.filtros, p_order: q.ordem ? q.ordem[0] : null, p_desc: q.ordem ? q.ordem[1] === "desc" : false, p_limit: q.limite || null }).then(r => r || []),
      lerDoc: (col, id) => rpc("escuna_get", { p_col: col, p_id: id }),
      gravar: ops => rpc("escuna_apply", { p_ops: ops.map(o => ({ col: o.col, id: o.id, tipo: o.tipo, dados: o.dados })) }),
      async enviarArquivo(file) {
        const id = novoId(24);
        const tk = await token().catch(() => { throw Object.assign(new Error("login"), { code: "sem_permissao" }); });
        let r;
        try {
          r = await fetch(`${base}/storage/v1/object/escuna/blobs/${id}`, { method: "POST", headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}`, "Content-Type": file.type || "application/octet-stream", "x-upsert": "true" }, body: file });
        } catch (e) { throw Object.assign(new Error("sem internet"), { code: "unavailable" }); }
        if (!r.ok) throw Object.assign(new Error("envio falhou"), { code: r.status === 403 ? "sem_permissao" : "erro" });
        return { id, url: `/_blob/${id}` };
      },
      observar(aoMudar, aoReconectar, aoEstado) {
        let desde = null, online = null;
        const volta = async () => {
          try {
            const r = await rpc("escuna_changes", { p_since: desde }, 10000);
            if (online !== true) { online = true; aoEstado(true); if (desde !== null) aoReconectar(); }
            if (desde !== null && r && r.cols && r.cols.length) aoMudar(r.cols);
            if (r && r.seq != null) desde = r.seq;
          } catch (e) {
            if (online !== false) { online = false; aoEstado(false); }
          }
          setTimeout(volta, document.hidden ? 15000 : 3000);
        };
        volta();
      },
      async urlArquivo(url) {
        const id = String(url).slice(7);
        if (cacheUrl.has(id)) return cacheUrl.get(id);
        const tk = await token();
        const r = await fetch(`${base}/storage/v1/object/authenticated/escuna/blobs/${id}`, { headers: { apikey: cfg.chavePublica, Authorization: `Bearer ${tk}` } });
        if (!r.ok) throw new Error("foto não encontrada");
        const b = await r.blob();
        // Só foto e PDF abrem aqui. Outro tipo vira arquivo comum: não roda como página.
        const u = URL.createObjectURL(/^(image\/(png|jpe?g|webp|gif|heic|heif)|application\/pdf)$/i.test(b.type) ? b : new Blob([b], { type: "application/octet-stream" }));
        cacheUrl.set(id, u);
        return u;
      },
    };
  }

  /* ================= 5. Escolha do modo ================= */
  let T = null;
  async function escolherTransporte() {
    const forcado = new URLSearchParams(location.search).get("modo");
    if (forcado !== "terra" && location.protocol !== "file:") {
      try {
        const r = await comTempo(fetch("/api/health", { cache: "no-store" }), 4000);
        const d = await r.json();
        if (d && d.app === "escuna") return transporteBarco();
      } catch (e) {}
    }
    const cfg = window.ESCUNA_NUVEM;
    if (cfg && cfg.url && cfg.chavePublica) return transporteNuvem(cfg);
    throw new Error("Não achei o notebook do barco nem a configuração da nuvem.");
  }

  /* ================= 6. Banco de dados (mesma forma que o Claude usava) ================= */
  const ouvintes = new Set();
  const cacheDoc = new Map();          // "col/id" -> dados vindos do servidor
  let fila = ls.get("escuna_fila", []); // gravações ainda não confirmadas pelo servidor
  const esperas = new Map();           // opId -> {ok, no}
  let conectado = false;

  const chave = (c, i) => c + "/" + i;
  const salvarFila = () => ls.set("escuna_fila", fila);

  function confere(d, filtros) {
    for (const [campo, op, v] of filtros) {
      const x = d[campo];
      if (x === undefined || x === null) { if (op === "==" ? v !== x : op !== "!=") return false; continue; }
      if (op === "==" && !(x === v)) return false;
      if (op === "!=" && !(x !== v)) return false;
      if (op === "<" && !(x < v)) return false;
      if (op === "<=" && !(x <= v)) return false;
      if (op === ">" && !(x > v)) return false;
      if (op === ">=" && !(x >= v)) return false;
    }
    return true;
  }
  function compara(a, b) {
    if (a === b) return 0;
    if (a === undefined || a === null) return -1;
    if (b === undefined || b === null) return 1;
    if (typeof a === typeof b) return a < b ? -1 : 1;
    return String(a) < String(b) ? -1 : 1;
  }

  function aplicarFila(col, id, base) {
    let d = base;
    for (const op of fila) {
      if (op.col !== col || op.id !== id) continue;
      if (op.tipo === "delete") d = null;
      else if (op.tipo === "set") d = limpo(op.dados);
      else if (op.tipo === "update") d = { ...(d || {}), ...limpo(op.dados) };
    }
    return d;
  }

  function vistaConsulta(o) {
    const mapa = new Map();
    for (const x of o.servidor || []) mapa.set(x.id, x.data);
    const tocados = new Set(fila.filter(op => op.col === o.q.col).map(op => op.id));
    for (const id of tocados) {
      const base = mapa.has(id) ? mapa.get(id) : (cacheDoc.has(chave(o.q.col, id)) ? cacheDoc.get(chave(o.q.col, id)) : null);
      const d = aplicarFila(o.q.col, id, base);
      if (d && confere(d, o.q.filtros)) mapa.set(id, d); else mapa.delete(id);
    }
    let docs = [...mapa.entries()].map(([id, data]) => ({ id, data }));
    if (o.q.ordem) {
      const [campo, dir] = o.q.ordem, s = dir === "desc" ? -1 : 1;
      docs.sort((a, b) => s * compara(a.data[campo], b.data[campo]) || compara(a.id, b.id));
    } else if (tocados.size) {
      docs.sort((a, b) => compara(a.id, b.id));
    }
    if (o.q.limite) docs = docs.slice(0, o.q.limite);
    return docs;
  }

  function snapDoc(col, id, data, doCache) {
    const d = data == null ? null : limpo(data);
    return { id, ref: refDoc(col, id), exists: d != null, data: () => (d == null ? undefined : limpo(d)), get: k => (d ? d[k] : undefined), metadata: { fromCache: doCache, hasPendingWrites: fila.some(op => op.col === col && op.id === id) } };
  }
  function snapConsulta(o, docs) {
    const ds = docs.map(x => snapDoc(o.q.col, x.id, x.data, o.doCache));
    return { docs: ds, size: ds.length, empty: !ds.length, forEach: f => ds.forEach(f), metadata: { fromCache: o.doCache, hasPendingWrites: fila.some(op => op.col === o.q.col) } };
  }

  function emitir(o) {
    if (!o.ativo) return;
    if (o.tipo === "consulta") {
      if (o.servidor === undefined && !fila.some(op => op.col === o.q.col) && !o.doCache) return;
      const docs = vistaConsulta(o);
      const ass = JSON.stringify([o.doCache, docs]);
      if (ass === o.ultima) return;
      o.ultima = ass;
      try { o.cb(snapConsulta(o, docs)); } catch (e) { console.error(e); }
    } else {
      if (o.servidor === undefined && !fila.some(op => op.col === o.col && op.id === o.id) && !o.doCache) return;
      const base = o.servidor === undefined ? (cacheDoc.has(chave(o.col, o.id)) ? cacheDoc.get(chave(o.col, o.id)) : null) : o.servidor;
      const d = aplicarFila(o.col, o.id, base);
      const ass = JSON.stringify([o.doCache, d]);
      if (ass === o.ultima) return;
      o.ultima = ass;
      try { o.cb(snapDoc(o.col, o.id, d, o.doCache)); } catch (e) { console.error(e); }
    }
  }

  async function buscar(o) {
    const minha = (o.versao = (o.versao || 0) + 1);
    try {
      if (o.tipo === "consulta") {
        const docs = await T.consultar(o.q);
        if (minha !== o.versao) return;
        for (const x of docs) cacheDoc.set(chave(o.q.col, x.id), x.data);
        o.servidor = docs;
      } else {
        const d = await T.lerDoc(o.col, o.id);
        if (minha !== o.versao) return;
        cacheDoc.set(chave(o.col, o.id), d);
        o.servidor = d;
      }
      o.doCache = false;
    } catch (e) {
      if (minha !== o.versao) return;
      o.doCache = true;
      if (e.code === "permission_denied" && o.err) { try { o.err(e); } catch (x) {} }
    }
    emitir(o);
  }

  let agendados = new Set(), timerBusca = null;
  function rebuscar(cols) {
    for (const c of cols) agendados.add(c);
    clearTimeout(timerBusca);
    timerBusca = setTimeout(() => {
      const todos = agendados.has("*"), cs = agendados;
      agendados = new Set();
      for (const o of ouvintes) {
        const c = o.tipo === "consulta" ? o.q.col : o.col;
        if (todos || cs.has(c)) buscar(o);
      }
    }, 120);
  }
  const emitirTodos = col => { for (const o of ouvintes) if (!col || (o.tipo === "consulta" ? o.q.col : o.col) === col) emitir(o); };

  // ---- envio das gravações (fila) ----
  let enviando = false, timerFila = null;
  let umPorVez = 0; // depois de uma recusa, manda um a um: um lançamento negado não derruba os bons
  async function enviarFila() {
    if (enviando || !T) return;
    enviando = true;
    clearTimeout(timerFila);
    try {
      while (fila.length) {
        const lote = fila.slice(0, umPorVez > 0 ? 1 : 50);
        try {
          await T.gravar(lote);
        } catch (e) {
          if (e.rede || e.code === "unauthenticated") {
            if (e.rede && conectado) { conectado = false; emitirTodos(); }
            timerFila = setTimeout(enviarFila, 2500);
            break;
          }
          if (lote.length > 1) { umPorVez = lote.length; continue; }
          if (umPorVez > 0) umPorVez--;
          // O servidor recusou (sem permissão ou dado inválido): descarta e avisa quem gravou.
          const ids = new Set(lote.map(o => o.opId));
          fila = fila.filter(o => !ids.has(o.opId)); salvarFila();
          for (const op of lote) { const w = esperas.get(op.opId); if (w) { w.no(e); esperas.delete(op.opId); } }
          rebuscar(lote.map(o => o.col));
          continue;
        }
        const ids = new Set(lote.map(o => o.opId));
        fila = fila.filter(o => !ids.has(o.opId)); salvarFila();
        conectado = true; if (umPorVez > 0) umPorVez--;
        for (const op of lote) {
          if (op.tipo === "delete") cacheDoc.set(chave(op.col, op.id), null);
          else if (op.tipo === "set") cacheDoc.set(chave(op.col, op.id), limpo(op.dados));
          else cacheDoc.set(chave(op.col, op.id), { ...(cacheDoc.get(chave(op.col, op.id)) || {}), ...limpo(op.dados) });
          const w = esperas.get(op.opId); if (w) { w.ok(); esperas.delete(op.opId); }
        }
        rebuscar([...new Set(lote.map(o => o.col))]);
      }
    } finally {
      enviando = false;
      ui.atualizar();
    }
  }

  function gravar(col, id, tipo, dados) {
    const op = { opId: novoId(16), col, id, tipo, dados: dados === undefined ? undefined : limpo(dados) };
    fila.push(op); salvarFila();
    emitirTodos(col);
    ui.atualizar();
    const p = new Promise((ok, no) => {
      esperas.set(op.opId, { ok, no });
      // Sem conexão: a gravação fica guardada no aparelho e o sistema segue.
      setTimeout(() => { if (esperas.has(op.opId) && fila.some(o => o.opId === op.opId)) { esperas.delete(op.opId); ok(); } }, 3500);
    });
    enviarFila();
    return p;
  }

  function validaNome(c) { if (!/^[A-Za-z0-9_]{1,64}$/.test(c)) throw new Error("Nome de coleção inválido: " + c); }

  function refDoc(col, id) {
    validaNome(col);
    return {
      id, path: col + "/" + id,
      async get() {
        if (fila.some(op => op.col === col && op.id === id) || !conectado) {
          try { if (conectado) await enviarFila(); } catch (e) {}
        }
        try {
          const d = await T.lerDoc(col, id);
          cacheDoc.set(chave(col, id), d);
          return snapDoc(col, id, aplicarFila(col, id, d), false);
        } catch (e) {
          if (!e.rede) throw e;
          const b = cacheDoc.has(chave(col, id)) ? cacheDoc.get(chave(col, id)) : null;
          return snapDoc(col, id, aplicarFila(col, id, b), true);
        }
      },
      set: dados => gravar(col, id, "set", dados || {}),
      update: dados => gravar(col, id, "update", dados || {}),
      delete: () => gravar(col, id, "delete"),
      onSnapshot(cb, err) {
        const o = { tipo: "doc", col, id, cb, err, ativo: true };
        ouvintes.add(o); buscar(o);
        return () => { o.ativo = false; ouvintes.delete(o); };
      },
    };
  }

  function consulta(col, filtros, ordem, limite) {
    validaNome(col);
    const q = { col, filtros, ordem, limite };
    return {
      where: (campo, op, v) => consulta(col, filtros.concat([[campo, op, v]]), ordem, limite),
      orderBy: (campo, dir) => consulta(col, filtros, [campo, dir === "desc" ? "desc" : "asc"], limite),
      limit: n => consulta(col, filtros, ordem, n),
      doc: id => refDoc(col, id == null ? novoId() : String(id)),
      async add(dados) { const id = novoId(); await gravar(col, id, "set", dados || {}); return refDoc(col, id); },
      async get() {
        const o = { tipo: "consulta", q, ativo: true };
        try { if (fila.some(op => op.col === col)) await enviarFila(); } catch (e) {}
        try {
          const docs = await T.consultar(q);
          for (const x of docs) cacheDoc.set(chave(col, x.id), x.data);
          o.servidor = docs; o.doCache = false;
        } catch (e) {
          if (!e.rede) throw e;
          o.servidor = [...cacheDoc.entries()].filter(([k, d]) => d && k.startsWith(col + "/")).map(([k, d]) => ({ id: k.slice(col.length + 1), data: d }))
            .filter(x => confere(x.data, filtros));
          o.doCache = true;
        }
        return snapConsulta(o, vistaConsulta(o));
      },
      onSnapshot(cb, err) {
        const o = { tipo: "consulta", q, cb, err, ativo: true };
        ouvintes.add(o); buscar(o);
        return () => { o.ativo = false; ouvintes.delete(o); };
      },
    };
  }

  const db = {
    collection: nome => consulta(nome, [], null, null),
    doc(caminho) {
      const p = String(caminho).split("/");
      if (p.length !== 2) throw new Error("Caminho inválido: " + caminho);
      return refDoc(p[0], p[1]);
    },
  };

  /* ================= 7. Usuário, arquivos, downloads ================= */
  let eu = null;
  const user = {
    me: async () => ({ id: eu.id, name: eu.name, isOwner: eu.isOwner }),
    async profiles(ids) {
      const out = {};
      try {
        const docs = await T.consultar({ col: "_dispositivos", filtros: [], ordem: null, limite: null });
        const m = new Map(docs.map(d => [d.id, d.data]));
        for (const id of ids) { const d = m.get(id); out[id] = { name: d ? d.nome : "Pessoa" }; }
      } catch (e) { for (const id of ids) out[id] = { name: "Pessoa" }; }
      return out;
    },
  };

  const assets = {
    async upload(file) { return T.enviarArquivo(file); },
  };

  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const u = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = u; a.download = filename || "arquivo"; a.style.display = "none";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 30000);
    },
  };

  // Em terra as fotos ficam na nuvem: troca "/_blob/..." pelo endereço real.
  function trocarFotos() {
    if (T.modo !== "terra") return;
    const attrs = ["src", "href", "data-url", "data-src"];
    const tratar = el => {
      for (const a of attrs) {
        const v = el.getAttribute && el.getAttribute(a);
        if (v && v.startsWith("/_blob/") && !el.__escunaBlob) {
          el.__escunaBlob = true;
          T.urlArquivo(v).then(u => el.setAttribute(a, u)).catch(() => {}).finally(() => { el.__escunaBlob = false; });
        }
      }
    };
    const varrer = raiz => { if (raiz.nodeType !== 1) return; tratar(raiz); raiz.querySelectorAll("[src^='/_blob/'],[href^='/_blob/'],[data-url^='/_blob/'],[data-src^='/_blob/']").forEach(tratar); };
    new MutationObserver(ms => { for (const m of ms) { if (m.type === "attributes") tratar(m.target); else m.addedNodes.forEach(varrer); } })
      .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: attrs });
    varrer(document.documentElement);
  }

  /* ================= 8. Tela de entrada e barra de situação ================= */
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ui = (function () {
    let caixa = null, barra = null, resolver = null, pedindo = false;
    const css = `
      #escLogin{position:fixed;inset:0;z-index:99999;background:linear-gradient(180deg,#0b2447,#15407f);display:flex;align-items:center;justify-content:center;padding:20px;font:16px/1.4 "Plus Jakarta Sans",system-ui,sans-serif}
      #escLogin form{background:#fff;color:#0f172a;border-radius:18px;padding:24px;width:min(380px,100%);box-shadow:0 20px 50px rgb(0 0 0/.35);display:grid;gap:12px}
      #escLogin h1{margin:0;font-size:24px;letter-spacing:-.02em;color:#0f172a;font-weight:800;line-height:1.15}#escLogin .marca{display:flex;align-items:center;gap:12px;margin-bottom:4px}#escLogin .marca img{width:52px;height:52px;border-radius:12px;flex:none}#escLogin .marca p{margin-top:3px}
      #escLogin button,#escMenu button,#escLogin input{font-family:inherit}
      .olhow{position:relative;display:block}.olhow>input{padding-right:48px!important;width:100%}.olhow>.olho,#escLogin .olhow>.olho{position:absolute;right:3px;top:50%;transform:translateY(-50%);width:42px;height:40px;padding:0;margin:0;border:0;background:none;box-shadow:none;border-radius:8px;display:grid;place-items:center;color:#64748b;cursor:pointer}.olho:hover{color:#1550b8!important}.olho svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      .olho:focus-visible,#escLogin button:focus-visible{outline:2px solid #d4a24c;outline-offset:1px}#escLogin p{margin:0;color:#64748b;font-size:14px}
      #escLogin label{font-size:13px;font-weight:600;color:#64748b;display:block;margin:0}#escLogin label input{margin-top:6px;width:100%}#escLogin label .olhow{margin-top:6px}#escLogin label .olhow input{margin-top:0}
      #escLogin input{font:16px inherit;padding:12px;border:1px solid #e6eaf0;border-radius:12px;background:#f3f6fa;color:#0f172a}
      #escLogin button{font:700 16px inherit;border:0;border-radius:12px;padding:13px;background:#1550b8;color:#fff;cursor:pointer}#escLogin button.ok:disabled{opacity:.6}
      #escLogin .err{color:#e5432a;font-size:14px;min-height:1em}
      #escLogin .abas{display:grid;grid-template-columns:1fr 1fr;gap:4px;background:#f3f6fa;border-radius:12px;padding:4px}
      #escLogin .abas button{background:transparent;color:#64748b;padding:9px;font-size:14px}
      #escLogin .abas button.on{background:#fff;color:#0f172a;box-shadow:0 1px 3px rgb(15 23 42/.15)}
      #escLogin form[data-aba=entrar] .so-criar{display:none}
      #escBarra{position:fixed;left:10px;bottom:calc(10px + env(safe-area-inset-bottom,0px));z-index:9999;font:600 12px "Plus Jakarta Sans",system-ui,sans-serif;background:#0b2447;color:#fff;border-radius:99px;padding:6px 12px;display:flex;gap:8px;align-items:center;box-shadow:0 6px 18px rgb(0 0 0/.25);cursor:pointer;max-width:calc(100vw - 20px)}
      #escBarra i{width:9px;height:9px;border-radius:50%;background:#3ad29f;flex:none}
      #escBarra{border:0}@media(max-width:600px){#escBarra:not(.off):not(.env){padding:9px;opacity:.9}#escBarra:not(.off):not(.env) span{display:none}}@media print{#escBarra{display:none}}
      #escBarra.off i{background:#ff8a73}#escBarra.off{background:#7a1d10}
      #escMenu{position:fixed;left:10px;bottom:calc(52px + env(safe-area-inset-bottom,0px));z-index:9999;background:#fff;color:#0f172a;border-radius:14px;padding:14px;box-shadow:0 12px 30px rgb(0 0 0/.3);font:14px "Plus Jakarta Sans",system-ui,sans-serif;display:grid;gap:8px;min-width:240px}
      #escMenu button{font:600 14px inherit;border:1px solid #e6eaf0;background:#f3f6fa;border-radius:10px;padding:9px;cursor:pointer;color:#0f172a}
      #escMenu small{color:#64748b}`;
    const marca = sub => `<div class="marca"><img src="icone-192.png" alt="" width="52" height="52"><div><h1>Sistema da escuna</h1><p>${sub}</p></div></div>`;
    // olhinho em todo campo de senha, inclusive nos que a tela cria depois
    const OLHO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/></svg>';
    const FECHADO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16M9.900 5.700A9 9 0 0 1 12 5.500c6 0 9.500 6.500 9.500 6.500a16 16 0 0 1-3 3.700M6.300 7.700A16 16 0 0 0 2.500 12S6 18.500 12 18.500a9 9 0 0 0 3.900-.9M10 10a3 3 0 0 0 4 4"/></svg>';
    function olho(inp) {
      if (inp.dataset.olho) return; inp.dataset.olho = "1";
      const cx = document.createElement("span"); cx.className = "olhow"; inp.parentNode.insertBefore(cx, inp); cx.appendChild(inp);
      const b = document.createElement("button"); b.type = "button"; b.className = "olho";
      const pinta = () => { const v = inp.type === "text"; b.innerHTML = v ? FECHADO : OLHO; b.setAttribute("aria-label", v ? "Esconder a senha" : "Mostrar a senha"); b.title = v ? "Esconder a senha" : "Mostrar a senha"; };
      b.onmousedown = e => e.preventDefault(); // não tira o cursor do campo
      b.onclick = e => { e.preventDefault(); e.stopPropagation(); inp.type = inp.type === "password" ? "text" : "password"; pinta(); };
      pinta(); cx.appendChild(b);
    }
    function olhos() {
      const ver = r => { if (r.nodeType !== 1) return; if (r.matches("input[type=password]")) olho(r); r.querySelectorAll("input[type=password]").forEach(olho); };
      estilo(); ver(document.documentElement);
      new MutationObserver(ms => { for (const m of ms) m.addedNodes.forEach(ver); }).observe(document.documentElement, { childList: true, subtree: true });
    }
    document.head ? olhos() : document.addEventListener("DOMContentLoaded", olhos);
    function estilo() { if (document.getElementById("escCss")) return; const s = document.createElement("style"); s.id = "escCss"; s.textContent = css; document.head.appendChild(s); }

    function formulario(modo, msg) {
      estilo();
      if (caixa) caixa.remove();
      caixa = document.createElement("div"); caixa.id = "escLogin";
      const aba = ls.get("escuna_aba", "entrar") === "criar" && modo === "barco" ? "criar" : "entrar";
      caixa.innerHTML = modo === "barco"
        ? `<form data-aba="${aba}">${marca("Capitão Gancho e Caminante")}
           <div class="abas"><button type="button" data-aba="entrar" class="${aba === "entrar" ? "on" : ""}">Entrar</button><button type="button" data-aba="criar" class="${aba === "criar" ? "on" : ""}">Criar conta</button></div>
           <label class="so-criar">Seu nome<input name="nome" autocomplete="name" maxlength="60"></label>
           <label>E-mail<input name="email" type="email" autocomplete="username" required></label>
           <label>Senha <small class="so-criar">(mínimo 8 caracteres)</small><input name="senha" type="password" autocomplete="${aba === "criar" ? "new-password" : "current-password"}" required minlength="${aba === "criar" ? 8 : 1}"></label>
           <label class="so-criar">PIN do administrador <small>(só o dono preenche)</small><input name="pin" inputmode="numeric" autocomplete="off"></label>
           <div class="err" role="alert">${msg || ""}</div><button class="ok">${aba === "criar" ? "Criar conta" : "Entrar"}</button>
           <p class="so-criar">Depois de criar a conta, o administrador libera a sua função (caixa, bar, cozinha…).</p></form>`
        : `<form>${marca("Acesso pela internet")}
           <label>E-mail<input name="email" type="email" autocomplete="username" required></label>
           <label>Senha<input name="senha" type="password" autocomplete="current-password" required></label>
           <div class="err" role="alert">${msg || ""}</div><button class="ok">Entrar</button></form>`;
      document.body.appendChild(caixa);
      const f = caixa.querySelector("form");
      const ant = ls.get("escuna_aparelho", null);
      if (ant && ant.email && f.email) f.email.value = ant.email;
      f.querySelectorAll(".abas button").forEach(b => { b.onclick = () => { ls.set("escuna_aba", b.dataset.aba); formulario(modo, ""); }; });
      f.onsubmit = async ev => {
        ev.preventDefault();
        const err = f.querySelector(".err"), bt = f.querySelector("button.ok");
        const rot = bt.textContent; bt.disabled = true; bt.textContent = "Entrando…"; err.textContent = "";
        try {
          const r = modo === "barco"
            ? await T.entrar({ modo: aba, nome: f.nome.value.trim(), email: f.email.value.trim(), senha: f.senha.value, pin: f.pin.value.trim() })
            : await T.entrar({ email: f.email.value.trim(), senha: f.senha.value });
          caixa.remove(); caixa = null;
          if (resolver) { const ok = resolver; resolver = null; ok(r); }
          else location.reload();
        } catch (e) { err.textContent = e.message || "Não consegui entrar"; bt.disabled = false; bt.textContent = rot; }
      };
      setTimeout(() => { if (!f.contains(document.activeElement)) (aba === "criar" && f.nome ? f.nome : f.email).focus(); }, 50);
    }

    function barraSituacao() {
      estilo();
      barra = document.createElement("button"); barra.type = "button"; barra.id = "escBarra"; barra.setAttribute("aria-label", "Situação da conexão e conta");
      barra.innerHTML = "<i></i><span></span>";
      barra.onclick = menu;
      document.body.appendChild(barra);
      atualizar();
    }
    function atualizar() {
      if (!barra) return;
      const n = fila.length;
      const local = T && T.modo === "barco" ? "notebook" : "internet";
      barra.classList.toggle("off", !conectado); barra.classList.toggle("env", n > 0);
      barra.querySelector("span").textContent = conectado
        ? (n ? `Enviando ${n}…` : (T && T.modo === "terra" ? "Terra · online" : "Barco · conectado"))
        : `Sem ${local}${n ? ` · ${n} guardado(s) no aparelho` : ""}`;
    }
    function menu() {
      const ant = document.getElementById("escMenu");
      if (ant) { ant.remove(); return; }
      const m = document.createElement("div"); m.id = "escMenu";
      m.innerHTML = `<b>${esc((eu && eu.name) || "")}</b><small>${T.modo === "barco" ? "Conectado ao notebook do barco" : "Conectado pela internet"}</small>
        <small>${fila.length ? fila.length + " lançamento(s) esperando envio" : "Tudo enviado"}</small>
        ${T.modo === "barco" ? '<button data-x="status">Situação da nuvem e backups</button>' : ""}
        <button data-x="senha">Trocar minha senha</button>
        <button data-x="todos">Sair de todos os aparelhos</button>
        <button data-x="trocar">Sair desta conta</button>`;
      m.onclick = ev => {
        const x = ev.target.dataset.x;
        if (x === "status") location.href = "status.html";
        if (x === "senha") {
          m.remove(); telaSenha(); return;
        }
        if (x === "todos") {
          if (!confirm("Sair desta conta em todos os celulares e computadores? Use se perdeu um aparelho. Você vai precisar entrar de novo.")) return;
          ev.target.disabled = true;
          T.sairDeTodos().then(() => { T.sair(); location.reload(); }).catch(e => { ev.target.disabled = false; alert(e.message || "Não consegui agora. Tente de novo."); });
          return;
        }
        if (x === "trocar") {
          if (fila.length && !confirm("Ainda há lançamentos não enviados neste aparelho. Eles serão enviados quando a conexão voltar. Trocar mesmo assim?")) return;
          T.sair(); location.reload();
        }
      };
      document.body.appendChild(m);
      const fora = e => { if (!m.contains(e.target) && !barra.contains(e.target)) { m.remove(); document.removeEventListener("mousedown", fora); } };
      document.addEventListener("mousedown", fora);
    }
    function telaSenha() {
      const d = document.createElement("div"); d.id = "escLogin"; d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true");
      d.innerHTML = `<form>${marca("Trocar minha senha")}<label>Senha atual<input name="a" type="password" autocomplete="current-password" required></label><label>Nova senha (mínimo 8 caracteres)<input name="n" type="password" autocomplete="new-password" required minlength="8"></label><div class="err" role="alert"></div><button class="ok">Trocar senha</button><button type="button" data-x style="background:#f3f6fa;color:#0f172a">Cancelar</button></form>`;
      const f = d.querySelector("form"), sai = () => d.remove();
      d.querySelector("[data-x]").onclick = sai; d.onkeydown = e => { if (e.key === "Escape") sai(); };
      f.onsubmit = ev => { ev.preventDefault(); const bt = f.querySelector(".ok"), er = f.querySelector(".err"); bt.disabled = true; er.textContent = "";
        T.trocarSenha(f.a.value, f.n.value).then(() => { f.innerHTML = marca("Senha trocada.") + '<button type="button" class="ok">Fechar</button>'; f.querySelector("button").onclick = sai; f.querySelector("button").focus(); })
          .catch(e => { er.textContent = e.message || "Não consegui trocar a senha."; bt.disabled = false; }); };
      document.body.appendChild(d); f.a.focus();
    }
    function pedirLogin(msg) {
      if (pedindo || caixa) return;
      pedindo = true;
      const ir = () => { pedindo = false; formulario(T.modo, msg); };
      document.body ? ir() : document.addEventListener("DOMContentLoaded", ir);
    }
    function esperarLogin(modo) {
      return new Promise(ok => { resolver = ok; const ir = () => formulario(modo); document.body ? ir() : document.addEventListener("DOMContentLoaded", ir); });
    }
    function erroFatal(msg) {
      const ir = () => { estilo(); const d = document.createElement("div"); d.id = "escLogin"; d.innerHTML = `<form><h1>Sistema da escuna</h1><p>${msg}</p><button type="button">Tentar de novo</button></form>`; d.querySelector("button").onclick = () => location.reload(); document.body.appendChild(d); };
      document.body ? ir() : document.addEventListener("DOMContentLoaded", ir);
    }
    return { pedirLogin, esperarLogin, barraSituacao, atualizar, erroFatal };
  })();

  /* ================= 9. Partida ================= */
  const pronto = (async () => {
    try { T = await escolherTransporte(); }
    catch (e) { ui.erroFatal(e.message); throw e; }
    eu = await T.quemSou();
    if (!eu) eu = await ui.esperarLogin(T.modo);
    document.documentElement.dataset.escunaModo = T.modo;
    T.observar(
      cols => { rebuscar(cols.includes("acessos") ? ["*"] : cols); },
      () => { rebuscar(["*"]); enviarFila(); },
      on => { conectado = on; if (on) enviarFila(); else emitirTodos(); ui.atualizar(); }
    );
    const iniciarUi = () => { ui.barraSituacao(); trocarFotos(); };
    document.body ? iniciarUi() : document.addEventListener("DOMContentLoaded", iniciarUi);
    window.addEventListener("online", () => enviarFila());
    return true;
  })();

  // Criar acesso para outra pessoa: só em terra (no barco cada um cria a conta no notebook).
  window.escunaConta = { modo: () => (T ? T.modo : null), criar: d => T.criarAcesso(d), copias: () => T.copias(), copia: dia => T.copia(dia) };

  window.claude = {
    async use(nome) {
      await pronto;
      if (nome === "db") return db;
      if (nome === "user") return user;
      if (nome === "assets") return assets;
      if (nome === "downloads") return downloads;
      return null; // 'sample' (leitura de voucher por IA) não existe sem o Claude: o sistema pede para digitar.
    },
  };
})();

// Atualização automática: quando sai uma versão nova, a tela se recarrega sozinha
// no mesmo link. Nunca no meio de um lançamento, e nunca sem conexão.
(function () {
  "use strict";
  const T = window.__escTempo || { cada: 60000, parado: 30000 };
  const CHAVE = "escuna_tela";
  let base = null, vendo = false, toque = Date.now(), comanda = null;
  // O programa da tela não expõe o estado dele: olhamos o que está desenhado.
  addEventListener("click", e => { const c = e.target.closest && e.target.closest('[data-act="abrir"]'); if (c) comanda = c.dataset.id; }, true);
  ["pointerdown", "keydown", "input", "scroll"].forEach(e => addEventListener(e, () => { toque = Date.now(); }, true));

  async function versao() {
    const partes = await Promise.all([location.pathname, "claude-local.js"].map(async u => {
      const r = await fetch(u, { cache: "no-cache" });
      if (!r.ok) throw new Error(r.status);
      return r.text();
    }));
    return partes.join("\n");
  }
  const visivel = el => el && !el.hidden && el.getClientRects().length > 0;
  function ocupado() {
    if (Date.now() - toque < T.parado) return true;
    const f = document.activeElement;
    if (f && /^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) return true;
    if (["#senhaBox", "#motivoBox", ".fmodal", "#escLogin", "#viewer",
      // formulário de voucher ou de edição de comanda aberto
      '[data-act="fecres"]', '[data-act="canc"]'].some(s => visivel(document.querySelector(s)))) return true;
    // algo digitado e ainda não salvo
    return [...document.querySelectorAll("input,textarea")].some(i =>
      !/^(checkbox|radio|date|file|button|submit|hidden|search)$/.test(i.type) && i.value !== i.defaultValue && visivel(i));
  }
  async function conferir() {
    if (vendo || document.hidden) return;
    vendo = true;
    try {
      const v = await versao();
      if (base === null) base = v;
      if (v !== base && !ocupado()) {
        const aba = document.querySelector("#tabs button.on");
        const dentro = visivel(document.querySelector('[data-act="fechar"]'));
        try { sessionStorage.setItem(CHAVE, JSON.stringify({ tab: aba && aba.dataset.tab, comanda: dentro ? comanda : null, rsub: (document.querySelector('[data-act="rsub"].on') || {}).dataset?.s || null })); } catch (e) {}
        location.reload();
      }
    } catch (e) { /* sem conexão: tenta de novo depois */ }
    vendo = false;
  }
  // depois de recarregar, volta para a mesma aba e a mesma comanda
  function voltar() {
    let t;
    try { t = JSON.parse(sessionStorage.getItem(CHAVE)); sessionStorage.removeItem(CHAVE); } catch (e) {}
    if (!t || !t.tab) return;
    let n = 0, abaOk = false;
    const i = setInterval(() => {
      if (++n > 80) return clearInterval(i);
      if (!abaOk) {
        const aba = document.querySelector('#tabs [data-tab="' + CSS.escape(t.tab) + '"]');
        if (!aba) return;
        aba.click(); abaOk = true;
        if (t.rsub) document.querySelector('[data-act="rsub"][data-s="' + CSS.escape(t.rsub) + '"]')?.click();
      }
      if (!t.comanda) return clearInterval(i);
      const c = document.querySelector('[data-act="abrir"][data-id="' + CSS.escape(t.comanda) + '"]');
      if (c) { c.click(); clearInterval(i); }
    }, 250);
  }
  addEventListener("load", () => { voltar(); conferir(); setInterval(conferir, T.cada); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { toque = 0; conferir(); } });
})();
