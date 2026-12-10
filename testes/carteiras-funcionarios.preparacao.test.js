"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const novo=require("../database/completar-carteiras-funcionarios"),antigo=require("../database/preparar-carteiras-professores");
const esperados={funcionarios:3,anteriores:1};
function registro(id,fonte){return{origem:"LIBERACAO",id_operacao:fonte.operacaoId(id),id_operador:6,id_funcionario:id,valor:"40.00",requisicao_hash:fonte.hashOperacao(id),observacao:fonte.OBS,cota_anterior:"0.00",cota_posterior:"40.00"};}
function dados(){return{usuarios:[
    {id_usuario:1,nome:"Conta técnica fictícia",perfil:"ADMIN",ativo_legado:1,habilitado:1,cargos:"",saldo_cota:"0.00"},
    {id_usuario:6,nome:"ANA LAURA TOMAZ SANTOS",perfil:"FUNCIONARIO",ativo_legado:0,habilitado:1,cargos:"PROFESSORA",saldo_cota:"3.50"},
    {id_usuario:7,nome:"Agente fictício",perfil:"FUNCIONARIO",ativo_legado:0,habilitado:1,cargos:"AGENTE DE ORGANIZACAO ESCOLAR",saldo_cota:"0.00"},
    {id_usuario:8,nome:"Diretora fictícia",perfil:"FUNCIONARIO",ativo_legado:0,habilitado:1,cargos:"DIRETOR ESCOLAR",saldo_cota:"0.00"}],
    operacoes:[registro(6,antigo)],estudantes:{divergencias:0,saldo_total:"123.45"},tabelas:{conta:{linhas:2,sha256:"fixture"}}};}
test("complemento: inclui agentes e direção, exclui conta técnica e preserva quem já gastou o crédito anterior",()=>{
    const p=novo.planejar(dados(),esperados);
    assert.equal(p.total_funcionarios,3);assert.equal(p.creditados_antes,1);assert.equal(p.quantidade_novos,2);assert.equal(p.credito_total,"80.00");
    assert.deepEqual(p.pendentes.map(u=>u.id_usuario),[7,8]);assert.equal(p.credito_total_geral,"120.00");
    assert.notEqual(novo.operacaoId(7),antigo.operacaoId(7));assert.equal(novo.operacaoId(7),novo.operacaoId(7));
});
test("complemento: repetição após compras reconhece todos os créditos sem acrescentar outros 40",()=>{
    const d=dados();d.operacoes.push(registro(7,novo),registro(8,novo));d.usuarios.find(u=>u.id_usuario===7).saldo_cota="5.00";
    const p=novo.planejar(d,esperados);assert.equal(p.status,"JA_EXECUTADO");assert.equal(p.quantidade_novos,0);assert.equal(p.credito_total,"0.00");assert.equal(p.creditados_complemento,2);
    d.operacoes[1].valor="80.00";assert.throws(()=>novo.planejar(d,esperados),/CREDITO_EXISTENTE_DIVERGENTE/);
});
test("complemento: lote parcial ou duplicado, quantidade e extratos divergentes bloqueiam o lançamento",()=>{
    const d=dados();d.operacoes.push(registro(7,novo));assert.throws(()=>novo.planejar(d,esperados),/COMPLEMENTO_PARCIAL/);
    d.operacoes=[registro(6,antigo),registro(6,novo)];assert.throws(()=>novo.planejar(d,esperados),/CREDITO_DUPLICADO/);
    assert.throws(()=>novo.planejar(dados()),/QUANTIDADE_DE_FUNCIONARIOS_MUDOU/);
    const e=dados();e.estudantes.divergencias=1;assert.throws(()=>novo.planejar(e,esperados),/EXTRATOS_DOS_ESTUDANTES_DIVERGENTES/);
});
test("complemento: alteração de saldo ou cargos muda a prévia e registros anteriores precisam ser íntegros",()=>{
    const d=dados(),p=novo.planejar(d,esperados);d.usuarios[2].saldo_cota="1.00";assert.notEqual(novo.planejar(d,esperados).fingerprint,p.fingerprint);
    d.operacoes[0].requisicao_hash="inválido";assert.throws(()=>novo.planejar(d,esperados),/CREDITO_EXISTENTE_DIVERGENTE/);
    d.operacoes=[];assert.throws(()=>novo.planejar(d,esperados),/LOTE_ANTERIOR_PRECISA_SER_CONFERIDO/);
});
