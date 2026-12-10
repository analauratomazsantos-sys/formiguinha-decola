"use strict";
const { test } = require('node:test'), assert = require('node:assert/strict');
const { planejar,operacaoId,hashOperacao,OBS,prepararEsquema } = require('../database/preparar-carteiras-professores');
function dados() { return { usuarios:[{id_usuario:6,nome:'ANA LAURA TOMAZ SANTOS',ativo_legado:0,perfil:'FUNCIONARIO',cargos:'PROFESSOR EDUCACAO BASICA II',habilitado:1,saldo_cota:'0.00'}],operacoes:[],estudantes:{saldo_total:'123.45',divergencias:0} }; }
test('preparação carteira: identificação estável v4, 40 LR e fingerprint alterado quando saldo muda', () => {
    const d=dados(),p=planejar(d,1); assert.equal(p.credito_total,'40.00'); assert.equal(p.quantidade,1);
    assert.match(operacaoId(6),/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.equal(operacaoId(6),operacaoId(6)); assert.notEqual(operacaoId(6),operacaoId(7));
    d.usuarios[0].saldo_cota='1.00'; assert.notEqual(planejar(d,1).fingerprint,p.fingerprint);
});
test('preparação carteira: repetição reconhece o crédito mesmo após compras e nunca acrescenta outros 40', () => {
    const d=dados(); d.usuarios[0].saldo_cota='5.00';
    d.operacoes.push({origem:'LIBERACAO',id_operacao:operacaoId(6),id_operador:6,id_funcionario:6,valor:'40.00',requisicao_hash:hashOperacao(6),observacao:OBS,cota_anterior:'0.00',cota_posterior:'40.00'});
    assert.equal(planejar(d,1).status,'JA_EXECUTADO'); assert.equal(planejar(d,1).credito_total,'0.00');
    d.operacoes[0].valor='80.00'; assert.throws(()=>planejar(d,1),/LOTE_EXISTENTE_DIVERGENTE/);
});
test('preparação carteira: quantidade, responsável e extratos divergentes impedem plano de aplicação', () => {
    assert.throws(()=>planejar(dados(),29),/QUANTIDADE_DE_PROFESSORES_MUDOU/);
    const d=dados(); d.estudantes.divergencias=1; assert.throws(()=>planejar(d,1),/EXTRATOS_DOS_ESTUDANTES_DIVERGENTES/);
    d.estudantes.divergencias=0;d.usuarios[0].nome='Outra pessoa';assert.throws(()=>planejar(d,1),/RESPONSAVEL_PRECISA_SER_CONFERIDA/);
});
test('preparação carteira: prévia somente lê, migração amplia enum uma vez e preserva origens anteriores', async () => {
    let tipo="enum('LIBERACAO','DISTRIBUICAO','CAIXA')",alteracoes=0;
    const db={async execute(sql){
        if(sql.includes('information_schema.TABLES'))return [[...Array(6)].map(()=>({ENGINE:'InnoDB'}))];
        if(sql.includes('TRIGGERS'))return [[]];
        return [[{COLUMN_TYPE:tipo}]];
    },async query(sql){assert.match(sql,/ENUM\('LIBERACAO','DISTRIBUICAO','CAIXA','COMPRA'\)/);alteracoes++;tipo="enum('LIBERACAO','DISTRIBUICAO','CAIXA','COMPRA')";}};
    assert.deepEqual(await prepararEsquema(db),{preparado:false,alterado:false});assert.equal(alteracoes,0);
    assert.deepEqual(await prepararEsquema(db,true),{preparado:true,alterado:true});
    assert.deepEqual(await prepararEsquema(db,true),{preparado:true,alterado:false});assert.equal(alteracoes,1);
});
