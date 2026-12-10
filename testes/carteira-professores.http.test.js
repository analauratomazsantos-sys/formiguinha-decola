"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict"), path = require("node:path"), crypto = require("node:crypto");
const express = require("express"), session = require("express-session"), bcrypt = require("bcryptjs");
const { criarBancoFalso } = require("./mercadinho.fake-db");
const { criarRotasAcessos } = require("../api/routes/acessosRouter");
test("HTTP carteira: caixa privado, CSRF, recibo, histórico pessoal e transferência do mesmo saldo", async () => {
    const db = criarBancoFalso(), app = express();
    for (const u of db.state.usuarios.values()) u.senha_hash = await bcrypt.hash("senha fictícia de teste", 4);
    db.state.usuarios.get(6).saldo_cota = "40.00";
    db.state.usuarios.set(7, { ...db.state.usuarios.get(6), id_usuario: 7, nome: "Agente fictício", email: "agente999", cargos: "AGENTE DE ORGANIZACAO ESCOLAR" });
    app.use(express.json()); app.use(express.urlencoded({ extended: true }));
    app.use(session({ secret: "carteira-apenas-fixtures-locais", resave: false, saveUninitialized: false }));
    app.set("view engine", "ejs"); app.set("views", path.join(__dirname, "../api/views"));
    app.use(criarRotasAcessos(db)); app.get("/painel", (req, res) => res.render("painel"));
    const server = await new Promise(resolve => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    function cliente() {
        let cookie = "";
        return { async request(rota, body, headers = {}) {
            const r = await fetch(base + rota, { method: body ? "POST" : "GET", redirect: "manual", headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
            const recebido = r.headers.get("set-cookie"); if (recebido) cookie = recebido.split(";")[0]; return r;
        } };
    }
    const token = html => /name="_csrf" value="([a-f0-9]{64})"/.exec(html)[1];
    async function entrar(c, email) {
        const html = await (await c.request("/login")).text();
        assert.equal((await c.request("/login", { email, senha: "senha fictícia de teste", _csrf: token(html) })).status, 302);
    }
    const admin = cliente(), prof = cliente(), anonimo = cliente();
    try {
        assert.equal((await anonimo.request("/caixa-professores")).status, 401);
        await entrar(admin, "teste@formiguinha.local"); await entrar(prof, "abc999");
        assert.equal((await prof.request("/caixa-professores")).status, 403);
        assert.equal((await prof.request("/caixa-professores", {})).status, 403);
        let html = await (await admin.request("/caixa-professores")).text();
        assert.match(html, /Professora fictícia — 40,00 LRCash/); assert.doesNotMatch(html, /Agente fictício/);
        const body = { id_operacao: crypto.randomUUID(), funcionarioId: "6", valor: "10.00", saldo_esperado: "40.00", observacao: "Uma mochila" };
        assert.equal((await admin.request("/caixa-professores", body)).status, 403);
        const headers = { "X-CSRF-Token": token(html) };
        const resposta = await admin.request("/caixa-professores", body, headers);
        assert.equal(resposta.status, 200); const { recibo } = await resposta.json();
        assert.equal(recibo.cota_posterior, "30.00");
        html = await (await admin.request(recibo.destino)).text(); assert.match(html, /Compra confirmada/); assert.match(html, /30,00 LRCash/);
        assert.equal((await admin.request("/caixa-professores", body, headers)).status, 200);
        html = await (await prof.request("/minha-cota")).text(); assert.match(html, /Minha carteira LRCash/); assert.match(html, /Compra pessoal no Armazém/); assert.match(html, /Uma mochila/);
        assert.equal((await prof.request(`/acessos/api/operacoes/COMPRA/${body.id_operacao}`)).status, 403);
        html = await (await prof.request("/lrcash")).text();
        assert.equal((await prof.request("/lrcash", { id_operacao: crypto.randomUUID(), estudanteId: "1", valor: "5.00", criterio: "DISTRIBUICAO_AULA", observacao: "Aula" }, { "X-CSRF-Token": token(html) })).status, 200);
        assert.equal(db.state.usuarios.get(6).saldo_cota, "25.00"); assert.equal(db.state.contas.get(10).saldo, "25.00");
        assert.equal(db.state.cotas.size, 2); assert.equal(db.state.movimentos.length, 1);
    } finally { await new Promise(resolve => server.close(resolve)); }
});
