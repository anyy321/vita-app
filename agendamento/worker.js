// Agendamento Aline Marins: controla os horários para não marcar duas clientes no mesmo horário.
import { DurableObject } from "cloudflare:workers";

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
