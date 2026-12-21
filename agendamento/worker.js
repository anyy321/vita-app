// Agendamento Aline Marins: controla os horários para não marcar duas clientes no mesmo horário.
import { DurableObject } from "cloudflare:workers";
import { VIP_JS } from "./vip-data.js";

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const min = h => +h.slice(0, 2) * 60 + +h.slice(3, 5);
const okDia = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
const okHora = h => /^\d{2}:\d{2}$/.test(h || "");

export class Agenda extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ag (id TEXT PRIMARY KEY, dia TEXT, hora TEXT, d INTEGER, nome TEXT, tel TEXT, servico TEXT, status TEXT, criado INTEGER)`);
  }
  ocupados(dia) {
    return this.sql.exec(`SELECT hora, d FROM ag WHERE dia = ? AND status != 'cancelado'`, dia).toArray();
  }
  reservar(r) {
    const bloco = d => Math.ceil(d / 60) * 60; // cada atendimento ocupa horas cheias (o intervalo fica dentro da hora)
    const ini = min(r.hora), fim = ini + bloco(r.d);
    const choque = this.ocupados(r.dia).some(o => { const i = min(o.hora); return ini < i + bloco(o.d) && i < fim; });
    if (choque) return { ok: false };
    const id = "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.sql.exec(`INSERT INTO ag VALUES (?,?,?,?,?,?,?,?,?)`, id, r.dia, r.hora, r.d, r.nome, r.tel, r.servico, "pendente", Date.now());
    return { ok: true, id };
  }
  lista(desde) {
    return this.sql.exec(`SELECT * FROM ag WHERE dia >= ? ORDER BY dia, hora`, desde).toArray();
  }
  mudar(id, status) {
    this.sql.exec(`UPDATE ag SET status = ? WHERE id = ?`, status, id);
    return { ok: true };
  }
  bloquear(dia, hora, d, motivo) {
    const id = "b" + Date.now().toString(36);
    this.sql.exec(`INSERT INTO ag VALUES (?,?,?,?,?,?,?,?,?)`, id, dia, hora, d, motivo || "Bloqueado", "", "", "bloqueio", Date.now());
    return { ok: true, id };
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const senhaVip = env.VIP_SENHA || "321";
    const tokenVip = await sha(senhaVip + "|aline-vip");
    const temVip = (req.headers.get("cookie") || "").split(/;\s*/).includes("vip=" + tokenVip);
    if (url.pathname === "/vip" || url.pathname === "/vip/") {
      if (!temVip) return new Response(PAGINA_SENHA, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      const base = await env.ASSETS.fetch(new Request(new URL("/", url), req));
      let html = await base.text();
      html = html.replace("<head>", '<head><script src="/api/vip.js"></script>');
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/vip-entrar" && req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      if (String(b.senha || "").trim() !== senhaVip) return J({ ok: false }, 401);
      return new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json", "set-cookie": `vip=${tokenVip}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax` } });
    }
    if (url.pathname === "/api/vip.js") {
      if (!temVip) return new Response("", { status: 403 });
      return new Response(VIP_JS + VIP_MARCA, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-store" } });
    }
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    const ag = env.AGENDA.get(env.AGENDA.idFromName("aline"));
    try {
      if (url.pathname === "/api/ocupados") {
        const dia = url.searchParams.get("dia");
        if (!okDia(dia)) return J({ erro: "dia" }, 400);
        return J({ ocupados: await ag.ocupados(dia) });
      }
      if (url.pathname === "/api/reservar" && req.method === "POST") {
        const b = await req.json();
        const r = { dia: b.dia, hora: b.hora, d: Math.max(15, Math.min(300, +b.d || 60)), nome: String(b.nome || "").slice(0, 80), tel: String(b.tel || "").slice(0, 30), servico: String(b.servico || "").slice(0, 120) };
        if (!okDia(r.dia) || !okHora(r.hora) || !r.nome) return J({ erro: "dados" }, 400);
        const res = await ag.reservar(r);
        return J(res, res.ok ? 200 : 409);
      }
      if (url.pathname.startsWith("/api/admin")) {
        const b = req.method === "POST" ? await req.json() : {};
        const senha = b.senha || url.searchParams.get("senha") || "";
        if (!env.ADMIN_SENHA || senha !== env.ADMIN_SENHA) return J({ erro: "senha" }, 401);
        if (url.pathname === "/api/admin/lista") {
          const hoje = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
          return J({ lista: await ag.lista(hoje) });
        }
        if (url.pathname === "/api/admin/status" && b.id && ["pendente", "confirmado", "cancelado"].includes(b.status)) return J(await ag.mudar(b.id, b.status));
        if (url.pathname === "/api/admin/bloquear" && okDia(b.dia) && okHora(b.hora)) return J(await ag.bloquear(b.dia, b.hora, Math.max(15, Math.min(600, +b.d || 60)), String(b.motivo || "").slice(0, 80)));
        return J({ erro: "acao" }, 400);
      }
      return J({ erro: "rota" }, 404);
    } catch (e) {
      return J({ erro: "servidor" }, 500);
    }
  },
};

async function sha(t) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const VIP_MARCA = `
window.__VIP = 1;
document.addEventListener("DOMContentLoaded", function () {
  document.title = "Aline Marins · Experiências VIP";
  var faixa = document.createElement("div");
  faixa.textContent = "✦ EXPERIÊNCIAS VIP · ACESSO EXCLUSIVO ✦";
  faixa.style.cssText = "position:sticky;top:0;z-index:50;text-align:center;padding:10px 12px;font:600 14px/1.3 system-ui,sans-serif;letter-spacing:.14em;color:#2E1D14;background:linear-gradient(135deg,#F3DDA6,#C99A4C)";
  document.body.insertBefore(faixa, document.body.firstChild);
});
`;

const PAGINA_SENHA = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Aline Marins · Experiências VIP</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#1E140E;color:#FBF5EA;font:19px/1.5 system-ui,-apple-system,sans-serif;padding:24px}
.c{max-width:420px;width:100%;text-align:center;display:flex;flex-direction:column;gap:16px}
h1{font:500 30px/1.2 Georgia,serif;color:#E9D3A1;margin:0}p{margin:0;color:#D8C7AC}
input{font-size:22px;text-align:center;padding:16px;border-radius:16px;border:1px solid #C99A4C;background:#140D09;color:#FBF5EA;letter-spacing:.2em}
button{font-size:19px;font-weight:700;padding:16px;border:0;border-radius:16px;background:linear-gradient(135deg,#F3DDA6,#C99A4C);color:#2E1D14}
.e{color:#F0A8A0;min-height:1.4em}</style></head><body><form class="c" id="f">
<p style="letter-spacing:.2em;font-size:14px;color:#C99A4C">ALINE MARINS</p><h1>Experiências VIP</h1>
<p>Área exclusiva. Digite a senha que você recebeu.</p>
<input id="s" type="password" inputmode="numeric" autocomplete="off" aria-label="Senha">
<button>Entrar</button><p class="e" id="e"></p></form>
<script>document.getElementById("f").onsubmit=function(ev){ev.preventDefault();fetch("/api/vip-entrar",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({senha:document.getElementById("s").value})}).then(function(r){if(r.ok)location.reload();else document.getElementById("e").textContent="Senha incorreta."}).catch(function(){document.getElementById("e").textContent="Sem conexão. Tente de novo."})}</script></body></html>`;
