"use strict";
// Manutenção autorizada: carteira pessoal de 40 LRCash e compras no mesmo saldo usado em transferências.
// Sem flags: somente leitura. --preparar: acrescenta COMPRA ao histórico. --creditar: crédito único por professor.
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), assert = require("node:assert/strict");
const { centavos, decimal } = require("../api/services/acessoFuncionarioService");
const { ehProfessor } = require("../api/services/cotaFuncionarioService");
const LOTE = "FD_PROFESSORES_40_20261210";
const OBS = `${LOTE} | Crédito pessoal para compras ou transferências | Responsável: Ana Laura Tomaz (usuário 6)`;
const ENUM_ANTIGO = "enum('LIBERACAO','DISTRIBUICAO','CAIXA')", ENUM_NOVO = "enum('LIBERACAO','DISTRIBUICAO','CAIXA','COMPRA')";
const hash = dado => crypto.createHash("sha256").update(typeof dado === "string" ? dado : JSON.stringify(dado)).digest("hex");
function operacaoId(id) {
    const bytes = Buffer.from(hash(`${LOTE}|${id}`).slice(0, 32), "hex");
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const h = bytes.toString("hex"); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
function hashOperacao(id) { return hash(["LIBERACAO", Number(id), 4000, "", OBS]); }
async function snapshot(db, travar = false) {
    const [usuarios] = await db.execute(`SELECT u.id_usuario, u.nome, u.ativo AS ativo_legado, a.perfil, a.cargos, a.habilitado,
        a.saldo_cota, a.trocar_senha, a.versao_sessao FROM usuario u INNER JOIN usuario_acesso a ON a.id_usuario=u.id_usuario ORDER BY u.id_usuario${travar ? " FOR UPDATE" : ""}`);
    const [operacoes] = await db.execute(`SELECT origem,id_operacao,id_operador,requisicao_hash,id_funcionario,CAST(valor AS CHAR) AS valor,
        CAST(cota_anterior AS CHAR) AS cota_anterior,CAST(cota_posterior AS CHAR) AS cota_posterior,id_aluno,id_conta,id_movimentacao,observacao,
        DATE_FORMAT(criado_em,'%Y-%m-%d %H:%i:%s') AS criado_em FROM cota_operacao ORDER BY origem,id_operacao${travar ? " FOR UPDATE" : ""}`);
    const [[estudantes]] = await db.execute(`SELECT (SELECT COUNT(*) FROM aluno) AS alunos,(SELECT COUNT(*) FROM conta) AS contas,
        (SELECT COUNT(*) FROM movimentacao) AS movimentacoes,(SELECT CAST(COALESCE(SUM(saldo),0) AS CHAR) FROM conta) AS saldo_total,
        (SELECT COUNT(*) FROM conta c LEFT JOIN (SELECT id_conta,SUM(CASE WHEN tipo='ENTRADA' THEN valor ELSE -valor END) AS saldo FROM movimentacao GROUP BY id_conta) m ON m.id_conta=c.id_conta WHERE c.saldo<>COALESCE(m.saldo,0)) AS divergencias`);
    return { usuarios: usuarios.map(u => ({...u})), operacoes: operacoes.map(o => ({...o})), estudantes: {...estudantes} };
}
function planejar(atual, esperados = 29) {
    if (Number(atual.estudantes.divergencias) !== 0) throw Error("EXTRATOS_DOS_ESTUDANTES_DIVERGENTES");
    const responsavel = atual.usuarios.find(u => Number(u.id_usuario) === 6);
    if (!responsavel || responsavel.nome !== "ANA LAURA TOMAZ SANTOS") throw Error("RESPONSAVEL_PRECISA_SER_CONFERIDA");
    const professores = atual.usuarios.filter(u => u.perfil === "FUNCIONARIO" && Number(u.habilitado) === 1 && Number(u.ativo_legado) === 0 && ehProfessor(u));
    if (professores.length !== esperados) throw Error("QUANTIDADE_DE_PROFESSORES_MUDOU");
    const existentes = professores.filter(p => {
        const anterior = atual.operacoes.find(o => o.origem === "LIBERACAO" && o.id_operacao === operacaoId(p.id_usuario));
        if (!anterior) return false;
        if (Number(anterior.id_operador) !== 6 || Number(anterior.id_funcionario) !== Number(p.id_usuario) || anterior.valor !== "40.00" || anterior.requisicao_hash !== hashOperacao(p.id_usuario) || anterior.observacao !== OBS || centavos(anterior.cota_posterior, true) - centavos(anterior.cota_anterior, true) !== 4000) throw Error("LOTE_EXISTENTE_DIVERGENTE");
        return true;
    });
    if (existentes.length && existentes.length !== professores.length) throw Error("LOTE_PARCIAL_PRECISA_SER_CONFERIDO");
    return { status: existentes.length ? "JA_EXECUTADO" : "PREPARADO", lote: LOTE, fingerprint: hash(atual), professores,
        quantidade: professores.length, credito_por_professor: "40.00", credito_total: existentes.length ? "0.00" : decimal(professores.length * 4000),
        estudantes: atual.estudantes, responsavel: "Ana Laura Tomaz (usuário 6)" };
}
async function prepararEsquema(db, aplicar = false) {
    const [tabelas] = await db.execute("SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('usuario','usuario_acesso','cota_operacao','aluno','conta','movimentacao')");
    if (tabelas.length !== 6 || tabelas.some(t => t.ENGINE.toUpperCase() !== "INNODB")) throw Error("ESTRUTURA_PRECISA_SER_CONFERIDA");
    const [gatilhos] = await db.execute("SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE IN ('usuario_acesso','cota_operacao')");
    if (gatilhos.length) throw Error("GATILHOS_PRECISAM_SER_CONFERIDOS");
    const [[coluna]] = await db.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cota_operacao' AND COLUMN_NAME='origem'");
    if (!coluna || ![ENUM_ANTIGO, ENUM_NOVO].includes(coluna.COLUMN_TYPE)) throw Error("ORIGENS_DO_HISTORICO_PRECISAM_SER_CONFERIDAS");
    if (aplicar && coluna.COLUMN_TYPE === ENUM_ANTIGO) {
        await db.query("ALTER TABLE cota_operacao MODIFY origem ENUM('LIBERACAO','DISTRIBUICAO','CAIXA','COMPRA') NOT NULL");
        const [[conferida]] = await db.execute("SELECT COLUMN_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='cota_operacao' AND COLUMN_NAME='origem'");
        if (conferida.COLUMN_TYPE !== ENUM_NOVO) throw Error("PREPARACAO_DO_HISTORICO_NAO_CONFIRMADA");
        return { preparado: true, alterado: true };
    }
    return { preparado: coluna.COLUMN_TYPE === ENUM_NOVO, alterado: false };
}
async function creditar(db, opcoes) {
    const backup = opcoes.backup;
    if (!backup || backup.verificado !== true || !/^[a-f0-9]{64}$/.test(backup.sha256) || !Number.isSafeInteger(backup.bytes) || backup.bytes < 1 || !backup.arquivo?.startsWith('/var/lib/mysql/.formiguinha-backups/')) throw Error("BACKUP_COMPLETO_NAO_CONFERIDO");
    const connection = await db.getConnection(); let transacao = false, travado = false;
    try {
        const [[lock]] = await connection.execute("SELECT GET_LOCK('formiguinha_carteiras_40_20261210',10) AS obtido");
        if (Number(lock.obtido) !== 1) throw Error("OUTRA_OPERACAO_EM_ANDAMENTO"); travado = true;
        const esquema = await prepararEsquema(connection);
        if (!esquema.preparado) throw Error("PREPARE_O_HISTORICO_ANTES_DE_CREDITAR");
        await connection.beginTransaction(); transacao = true;
        const antes = await snapshot(connection, true), plano = planejar(antes, opcoes.esperados);
        if (plano.status === "JA_EXECUTADO") { await connection.rollback(); transacao = false; return plano; }
        if (plano.fingerprint !== opcoes.fingerprint) throw Error("PREVIA_DO_BANCO_MUDOU");
        for (const p of plano.professores) {
            const anterior = decimal(centavos(p.saldo_cota, true)), posterior = decimal(centavos(anterior, true) + 4000);
            const [saldo] = await connection.execute("UPDATE usuario_acesso SET saldo_cota=? WHERE id_usuario=? AND perfil='FUNCIONARIO' AND habilitado=1 AND saldo_cota=?", [posterior,p.id_usuario,anterior]);
            if (saldo.affectedRows !== 1) throw Error("CREDITO_NAO_CONFIRMADO");
            await connection.execute(`INSERT INTO cota_operacao (origem,id_operacao,id_operador,requisicao_hash,id_funcionario,valor,cota_anterior,cota_posterior,observacao)
                VALUES ('LIBERACAO',?,6,?,?,'40.00',?,?,?)`, [operacaoId(p.id_usuario),hashOperacao(p.id_usuario),p.id_usuario,anterior,posterior,OBS]);
        }
        const depois = await snapshot(connection);
        assert.deepEqual(depois.estudantes, antes.estudantes);
        const ids = new Set(plano.professores.map(p => Number(p.id_usuario)));
        assert.deepEqual(depois.usuarios, antes.usuarios.map(p => ids.has(Number(p.id_usuario)) ? { ...p, saldo_cota: decimal(centavos(p.saldo_cota, true) + 4000) } : p));
        const novas = depois.operacoes.filter(o => o.origem === "LIBERACAO" && ids.has(Number(o.id_funcionario)) && o.id_operacao === operacaoId(o.id_funcionario));
        assert.equal(novas.length, plano.quantidade);
        const novosIds = new Set(novas.map(o => o.id_operacao));
        assert.deepEqual(depois.operacoes.filter(o => !novosIds.has(o.id_operacao)), antes.operacoes);
        assert.equal(planejar(depois, opcoes.esperados).status, "JA_EXECUTADO");
        await connection.commit(); transacao = false;
        const conferido = planejar(await snapshot(connection), opcoes.esperados);
        if (conferido.status !== "JA_EXECUTADO") throw Error("COMMIT_PRECISA_SER_CONFERIDO");
        return { ...plano, status: "APLICADO_E_CONFERIDO", backup, executado_em: new Date().toISOString(),
            professores: plano.professores.map(p => ({ id_usuario:p.id_usuario,nome:p.nome,saldo_anterior:p.saldo_cota,credito:"40.00",saldo_posterior:decimal(centavos(p.saldo_cota,true)+4000),id_operacao:operacaoId(p.id_usuario) })),
            estudantes_apos: depois.estudantes, operacoes_anteriores_sha256: hash(antes.operacoes), novas_operacoes: novas };
    } catch (erro) { if (transacao) await connection.rollback().catch(() => {}); throw erro; }
    finally { if (travado) await connection.execute("SELECT RELEASE_LOCK('formiguinha_carteiras_40_20261210')").catch(() => {}); connection.release(); }
}
async function main(args) {
    const opcoes = { esperados: 29 }; let preparar = false, aplicar = false, relatorio;
    for (let i=0;i<args.length;i++) {
        if (args[i] === "--preparar") preparar = true;
        else if (args[i] === "--creditar") aplicar = true;
        else if (args[i] === "--fingerprint") opcoes.fingerprint = args[++i];
        else if (args[i] === "--backup") opcoes.backup = JSON.parse(fs.readFileSync(args[++i],"utf8"));
        else if (args[i] === "--relatorio") relatorio = args[++i];
        else throw Error("ARGUMENTO_INVALIDO");
    }
    require('dotenv').config({ path: path.join(__dirname,'..','.env'), quiet:true });
    const db = require('../api/config/database');
    try {
        const esquema = await prepararEsquema(db, preparar);
        const resultado = aplicar ? await creditar(db,opcoes) : { ...planejar(await snapshot(db),opcoes.esperados), esquema };
        if (relatorio) {
            const relativo = path.relative(path.resolve(__dirname,'..'),path.resolve(relatorio));
            if (!path.isAbsolute(relatorio) || !relativo.startsWith('..'+path.sep)) throw Error("GUARDE_O_RELATORIO_FORA_DO_PROJETO");
            fs.writeFileSync(relatorio, JSON.stringify(resultado,null,2)+'\n',{flag:'wx',mode:0o600});
        }
        console.log(JSON.stringify({ status:resultado.status,lote:resultado.lote,fingerprint:resultado.fingerprint,quantidade:resultado.quantidade,credito_por_professor:resultado.credito_por_professor,credito_total:resultado.credito_total,esquema:resultado.esquema,estudantes:resultado.estudantes,relatorio }));
    } finally { await db.end(); }
}
if (require.main === module) main(process.argv.slice(2)).catch(erro => { console.error(JSON.stringify({status:'NAO_CONFIRMADO',codigo:erro.code || (/^[A-Z_]+$/.test(erro.message) ? erro.message : 'CONFERIR_EXECUCAO')})); process.exitCode=1; });
module.exports = { LOTE,OBS,operacaoId,hashOperacao,planejar,prepararEsquema,creditar };
