"use strict";
const { test } = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto");
const { criarBancoFalso } = require("./mercadinho.fake-db");
const { criarServicoCotas, validar, ehProfessor } = require("../api/services/cotaFuncionarioService");
const compra = (extra = {}) => ({ id_operacao: crypto.randomUUID(), funcionarioId: "6", valor: "7.50", saldo_esperado: "40.00", observacao: "Caderno e chaveiro", ...extra });
const presente = (extra = {}) => ({ id_operacao: crypto.randomUUID(), estudanteId: "1", criterio: "DISTRIBUICAO_AULA", valor: "5.00", observacao: "Participação em aula", ...extra });
async function preparar() {
    const db = criarBancoFalso(), s = criarServicoCotas(db);
    await s.liberar({ id_operacao: crypto.randomUUID(), funcionarioId: "6", valor: "40.00", observacao: "Carteira pessoal" }, 5);
    return { db, s };
}
test("carteira: compra pessoal e presente ao aluno utilizam os mesmos 40 LRCash", async () => {
    const { db, s } = await preparar();
    const recibo = await s.comprar(compra(), 5);
    assert.equal(recibo.nome, "Professora fictícia"); assert.equal(recibo.valor, "7.50");
    assert.equal(recibo.cota_anterior, "40.00"); assert.equal(recibo.cota_posterior, "32.50");
    assert.equal(db.state.movimentos.length, 0); assert.equal(db.state.contas.get(10).saldo, "20.00");
    await s.distribuir(presente(), 6);
    assert.equal(db.state.usuarios.get(6).saldo_cota, "27.50");
    assert.equal(db.state.contas.get(10).saldo, "25.00"); assert.equal(db.state.contas.get(20).saldo, "7.00");
    const historico = await s.historico(6);
    assert.equal(historico.length, 3); assert.equal(historico.filter(r => r.origem === "COMPRA").length, 1);
    assert.deepEqual(await s.historico(999), []);
});
test("carteira: compra e distribuição simultâneas nunca gastam o saldo duas vezes", async () => {
    const { db, s } = await preparar();
    const resultados = await Promise.allSettled([s.comprar(compra({ valor: "25.00" }), 5), s.distribuir(presente({ valor: "25.00" }), 6)]);
    assert.equal(resultados.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(resultados.find(r => r.status === "rejected").reason.status, 409);
    assert.equal(db.state.usuarios.get(6).saldo_cota, "15.00");
    assert.equal(db.state.cotas.size, 2);
});
test("carteira: repetir a compra, inclusive simultaneamente, cobra uma única vez", async () => {
    const { db, s } = await preparar(), body = compra();
    const resultados = await Promise.all([s.comprar(body, 5), s.comprar(body, 5)]);
    assert.equal(resultados.filter(r => r.repetida).length, 1);
    assert.equal(db.state.usuarios.get(6).saldo_cota, "32.50"); assert.equal(db.state.cotas.size, 2);
    assert.equal((await s.comprar(body, 5)).repetida, true);
    await assert.rejects(s.comprar({ ...body, valor: "8.00" }, 5), { status: 409 });
    assert.equal(db.state.usuarios.get(6).saldo_cota, "32.50");
});
test("carteira: resposta perdida após commit é recuperada pelo recibo sem nova cobrança", async () => {
    const { db, s } = await preparar(), body = compra();
    db.state.falhar = "resposta_commit";
    await assert.rejects(s.comprar(body, 5), { code: "ECONNRESET" });
    db.state.falhar = null;
    assert.equal((await s.consultar("COMPRA", body.id_operacao, 5)).cota_posterior, "32.50");
    assert.equal((await s.comprar(body, 5)).repetida, true);
    assert.equal(db.state.cotas.size, 2); assert.equal(db.state.usuarios.get(6).saldo_cota, "32.50");
});
test("carteira: falha no recibo desfaz também o débito, sem mudar os alunos", async () => {
    const { db, s } = await preparar(); db.state.falhar = "recibo_cota";
    await assert.rejects(s.comprar(compra(), 5), { code: "ER_TEST_FAILURE" });
    assert.equal(db.state.usuarios.get(6).saldo_cota, "40.00"); assert.equal(db.state.cotas.size, 1);
    assert.equal(db.state.contas.get(10).saldo, "20.00"); assert.equal(db.state.movimentos.length, 0);
});
test("carteira: somente o caixa administrador cobra e o saldo informado não autoriza excesso", async () => {
    const { db, s } = await preparar();
    await assert.rejects(s.comprar(compra({ perfil: "ADMIN" }), 6), { status: 403 });
    await assert.rejects(s.comprar(compra({ valor: "40.01" }), 5), { status: 409 });
    await assert.rejects(s.comprar(compra({ saldo_esperado: "1000.00" }), 5), { status: 409 });
    assert.equal(db.state.cotas.size, 1); assert.equal(db.state.usuarios.get(6).saldo_cota, "40.00");
    assert.equal((await s.comprar(compra({ valor: "40.00" }), 5)).cota_posterior, "0.00");
});
test("carteira: recusa conta desabilitada, perfil indevido e recibo de outro operador", async () => {
    const { db, s } = await preparar(), body = compra();
    db.state.usuarios.get(6).ativo = 0;
    await assert.rejects(s.comprar(body, 5), { status: 401 });
    db.state.usuarios.get(6).ativo = 1;
    db.state.usuarios.set(8, { ...db.state.usuarios.get(5), id_usuario: 8 });
    await assert.rejects(s.comprar({ ...body, funcionarioId: "8" }, 5), { status: 400 });
    db.state.usuarios.get(6).perfil = "VISITANTE";
    await assert.rejects(s.comprar(body, 5), { status: 401 });
    db.state.usuarios.get(6).perfil = "FUNCIONARIO";
    await s.comprar(body, 5);
    await assert.rejects(s.consultar("COMPRA", body.id_operacao, 6), { status: 403 });
    db.state.usuarios.get(5).ativo = 0;
    await assert.rejects(s.comprar(body, 5), { status: 401 });
    assert.equal(db.state.usuarios.get(6).saldo_cota, "32.50");
});
test("carteira: agentes, direção e coordenação compram e transferem do mesmo saldo", async () => {
    for (const cargo of ["AGENTE DE ORGANIZACAO ESCOLAR", "DIRETOR ESCOLAR", "COORDENADOR DE GESTAO PEDAGOGICA", "COORDENADOR DE ORGANIZACAO ESCOLAR"]) {
        const { db, s } = await preparar();
        db.state.usuarios.get(6).cargos = cargo;
        await s.comprar(compra(), 5);
        await s.distribuir(presente(), 6);
        assert.equal(db.state.usuarios.get(6).saldo_cota, "27.50", cargo);
        assert.equal(db.state.contas.get(10).saldo, "25.00");
        assert.equal(db.state.movimentos.length, 1);
    }
});
test("carteira: valores e identificação inválidos são recusados antes de abrir transação", () => {
    for (const valor of ["-1", "0", "1.001", "1e3", {}, [], "999999999"])
        assert.throws(() => validar(compra({ valor }), "COMPRA"), { status: 400 });
    for (const extra of [{ observacao: "" }, { observacao: "x\ntexto" }, { funcionarioId: "1 OR 1=1" }, { saldo_esperado: undefined }, { id_operacao: "abc" }])
        assert.throws(() => validar(compra(extra), "COMPRA"), { status: 400 });
    assert.equal(ehProfessor({ cargos: "COORDENADOR / PROFESSOR EDUCACAO BASICA II" }), true);
    assert.equal(ehProfessor({ cargos: "AGENTE DE ORGANIZACAO ESCOLAR" }), false);
});
