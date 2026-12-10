"use strict";
// Sem --creditar: apenas consulta. Complementa os 40 LRCash sem repetir o lote anterior.
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), assert = require("node:assert/strict");
const { centavos, decimal } = require("../api/services/acessoFuncionarioService");
const anterior = require("./preparar-carteiras-professores");
const LOTE = "FD_FUNCIONARIOS_40_20261210";
const OBS = `${LOTE} | Complemento do crédito pessoal de 40 LRCash para todos os funcionários | Responsável: Ana Laura Tomaz (usuário 6)`;
const hash = valor => crypto.createHash("sha256").update(JSON.stringify(valor)).digest("hex");
function operacaoId(id) {
    const b = Buffer.from(hash([LOTE, Number(id)]).slice(0, 32), "hex");
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    const h = b.toString("hex"); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
const hashOperacao = id => hash(["LIBERACAO", Number(id), 4000, "", OBS]);
async function snapshot(db, travar = false) {
    const [usuarios] = await db.execute(`SELECT u.id_usuario,u.nome,u.ativo AS ativo_legado,a.perfil,a.cargos,a.habilitado,
        CAST(a.saldo_cota AS CHAR) AS saldo_cota,a.trocar_senha,a.versao_sessao FROM usuario u
        INNER JOIN usuario_acesso a ON a.id_usuario=u.id_usuario ORDER BY u.id_usuario${travar ? " FOR UPDATE" : ""}`);
    const [operacoes] = await db.execute(`SELECT origem,id_operacao,id_operador,requisicao_hash,id_funcionario,CAST(valor AS CHAR) AS valor,
        CAST(cota_anterior AS CHAR) AS cota_anterior,CAST(cota_posterior AS CHAR) AS cota_posterior,id_aluno,id_conta,id_movimentacao,observacao,
        DATE_FORMAT(criado_em,'%Y-%m-%d %H:%i:%s') AS criado_em FROM cota_operacao ORDER BY origem,id_operacao${travar ? " FOR UPDATE" : ""}`);
    const [[estudantes]] = await db.execute(`SELECT (SELECT COUNT(*) FROM aluno) AS alunos,(SELECT COUNT(*) FROM conta) AS contas,
        (SELECT COUNT(*) FROM movimentacao) AS movimentacoes,(SELECT CAST(COALESCE(SUM(saldo),0) AS CHAR) FROM conta) AS saldo_total,
        (SELECT COUNT(*) FROM conta c LEFT JOIN (SELECT id_conta,SUM(CASE WHEN tipo='ENTRADA' THEN valor ELSE -valor END) AS saldo FROM movimentacao GROUP BY id_conta) m ON m.id_conta=c.id_conta WHERE c.saldo<>COALESCE(m.saldo,0)) AS divergencias`);
    const tabelas = {};
    for (const [t,id] of [["aluno","id_aluno"],["conta","id_conta"],["movimentacao","id_movimentacao"]]) {
        const [rows] = await db.execute(`SELECT * FROM ${t} ORDER BY ${id}`);
        tabelas[t] = { linhas:rows.length, sha256:hash(rows) };
    }
    return { usuarios:usuarios.map(u=>({...u})),operacoes:operacoes.map(o=>({...o})),estudantes:{...estudantes},tabelas };
}
function conferirRegistro(operacoes, id, identificador, requisicao, observacao) {
    const o = operacoes.find(o=>o.origem==="LIBERACAO" && o.id_operacao===identificador);
    if (!o) return false;
    if (Number(o.id_operador)!==6 || Number(o.id_funcionario)!==Number(id) || o.valor!=="40.00" || o.requisicao_hash!==requisicao ||
        o.observacao!==observacao || centavos(o.cota_posterior,true)-centavos(o.cota_anterior,true)!==4000) throw Error("CREDITO_EXISTENTE_DIVERGENTE");
    return true;
}
function planejar(atual, esperados = { funcionarios:36, anteriores:29 }) {
    if (Number(atual.estudantes.divergencias)!==0) throw Error("EXTRATOS_DOS_ESTUDANTES_DIVERGENTES");
    if (!atual.usuarios.some(u=>Number(u.id_usuario)===6 && u.nome==="ANA LAURA TOMAZ SANTOS")) throw Error("RESPONSAVEL_PRECISA_SER_CONFERIDA");
    const funcionarios = atual.usuarios.filter(u=>u.perfil==="FUNCIONARIO" && Number(u.habilitado)===1 && Number(u.ativo_legado)===0);
    if (funcionarios.length!==esperados.funcionarios) throw Error("QUANTIDADE_DE_FUNCIONARIOS_MUDOU");
    const creditadosAntes=[], complementados=[], pendentes=[];
    for (const u of funcionarios) {
        const antigo=conferirRegistro(atual.operacoes,u.id_usuario,anterior.operacaoId(u.id_usuario),anterior.hashOperacao(u.id_usuario),anterior.OBS);
        const novo=conferirRegistro(atual.operacoes,u.id_usuario,operacaoId(u.id_usuario),hashOperacao(u.id_usuario),OBS);
        if (antigo && novo) throw Error("CREDITO_DUPLICADO_NO_HISTORICO");
        if (antigo) creditadosAntes.push(u.id_usuario);
        else if (novo) complementados.push(u.id_usuario);
        else pendentes.push(u);
    }
    if (creditadosAntes.length!==esperados.anteriores) throw Error("LOTE_ANTERIOR_PRECISA_SER_CONFERIDO");
    if (complementados.length && pendentes.length) throw Error("COMPLEMENTO_PARCIAL_PRECISA_SER_CONFERIDO");
    return { status:pendentes.length?"PREPARADO":"JA_EXECUTADO",lote:LOTE,fingerprint:hash(atual),
        total_funcionarios:funcionarios.length,creditados_antes:creditadosAntes.length,creditados_complemento:complementados.length,
        quantidade_novos:pendentes.length,credito_por_funcionario:"40.00",credito_total:decimal(pendentes.length*4000),
        credito_total_geral:decimal(funcionarios.length*4000),funcionarios,pendentes,estudantes:atual.estudantes,tabelas:atual.tabelas };
}
async function creditar(db, opcoes) {
    const backup=opcoes.backup;
    if (!backup || backup.verificado!==true || !/^[a-f0-9]{64}$/.test(backup.sha256) || !Number.isSafeInteger(backup.bytes) || backup.bytes<1 ||
        !backup.arquivo?.startsWith("/var/lib/mysql/.formiguinha-backups/")) throw Error("BACKUP_COMPLETO_NAO_CONFERIDO");
    const connection=await db.getConnection(); let transacao=false,travado=false;
    try {
        const [[lock]]=await connection.execute("SELECT GET_LOCK('formiguinha_funcionarios_40_20261210',10) AS obtido");
        if (Number(lock.obtido)!==1) throw Error("OUTRA_OPERACAO_EM_ANDAMENTO"); travado=true;
        if (!(await anterior.prepararEsquema(connection)).preparado) throw Error("HISTORICO_PRECISA_SER_CONFERIDO");
        await connection.beginTransaction(); transacao=true;
        const antes=await snapshot(connection,true),plano=planejar(antes,opcoes.esperados);
        if (plano.status==="JA_EXECUTADO") { await connection.rollback();transacao=false;return plano; }
        if (plano.fingerprint!==opcoes.fingerprint) throw Error("PREVIA_DO_BANCO_MUDOU");
        for (const u of plano.pendentes) {
            const antes=decimal(centavos(u.saldo_cota,true)),depois=decimal(centavos(antes,true)+4000);
            const [saldo]=await connection.execute("UPDATE usuario_acesso SET saldo_cota=? WHERE id_usuario=? AND perfil='FUNCIONARIO' AND habilitado=1 AND saldo_cota=?",[depois,u.id_usuario,antes]);
            if (saldo.affectedRows!==1) throw Error("CREDITO_NAO_CONFIRMADO");
            await connection.execute(`INSERT INTO cota_operacao (origem,id_operacao,id_operador,requisicao_hash,id_funcionario,valor,cota_anterior,cota_posterior,observacao)
                VALUES ('LIBERACAO',?,6,?,?,'40.00',?,?,?)`,[operacaoId(u.id_usuario),hashOperacao(u.id_usuario),u.id_usuario,antes,depois,OBS]);
        }
        const depois=await snapshot(connection),novosIds=new Set(plano.pendentes.map(u=>operacaoId(u.id_usuario))),ids=new Set(plano.pendentes.map(u=>Number(u.id_usuario)));
        assert.deepEqual(depois.estudantes,antes.estudantes); assert.deepEqual(depois.tabelas,antes.tabelas);
        assert.deepEqual(depois.usuarios,antes.usuarios.map(u=>ids.has(Number(u.id_usuario))?{...u,saldo_cota:decimal(centavos(u.saldo_cota,true)+4000)}:u));
        assert.deepEqual(depois.operacoes.filter(o=>!(o.origem==="LIBERACAO" && novosIds.has(o.id_operacao))),antes.operacoes);
        const conferido=planejar(depois,opcoes.esperados); assert.equal(conferido.status,"JA_EXECUTADO");
        assert.equal(conferido.creditados_complemento,plano.quantidade_novos);
        await connection.commit();transacao=false;
        assert.equal(planejar(await snapshot(connection),opcoes.esperados).status,"JA_EXECUTADO");
        return {...plano,status:"APLICADO_E_CONFERIDO",backup,executado_em:new Date().toISOString(),pendentes:[],
            creditados_complemento:conferido.creditados_complemento,tabelas_depois:depois.tabelas,
            novos_creditos:plano.pendentes.map(u=>({id_usuario:u.id_usuario,nome:u.nome,cargos:u.cargos,saldo_anterior:u.saldo_cota,credito:"40.00",saldo_posterior:decimal(centavos(u.saldo_cota,true)+4000),id_operacao:operacaoId(u.id_usuario)})),
            funcionarios:conferido.funcionarios,operacoes_anteriores_sha256:hash(antes.operacoes)};
    } catch (erro) { if(transacao)await connection.rollback().catch(()=>{});throw erro; }
    finally { if(travado)await connection.execute("SELECT RELEASE_LOCK('formiguinha_funcionarios_40_20261210')").catch(()=>{});connection.release(); }
}
async function main(args) {
    const opcoes={};let aplicar=false,relatorio;
    for(let i=0;i<args.length;i++) {
        if(args[i]==="--creditar")aplicar=true;
        else if(args[i]==="--fingerprint")opcoes.fingerprint=args[++i];
        else if(args[i]==="--backup")opcoes.backup=JSON.parse(fs.readFileSync(args[++i],"utf8"));
        else if(args[i]==="--relatorio")relatorio=args[++i];
        else throw Error("ARGUMENTO_INVALIDO");
    }
    if(relatorio) {
        const relativo=path.relative(path.resolve(__dirname,".."),path.resolve(relatorio));
        if(!path.isAbsolute(relatorio)||!relativo.startsWith(".."+path.sep))throw Error("GUARDE_O_RELATORIO_FORA_DO_PROJETO");
        if(fs.existsSync(relatorio))throw Error("RELATORIO_JA_EXISTE_CONFIRA_A_EXECUCAO");
    }
    require("dotenv").config({path:path.join(__dirname,"..",".env"),quiet:true});
    const db=require("../api/config/database");
    try {
        if(!(await anterior.prepararEsquema(db)).preparado)throw Error("HISTORICO_PRECISA_SER_CONFERIDO");
        const r=aplicar?await creditar(db,opcoes):planejar(await snapshot(db));
        if(relatorio)fs.writeFileSync(relatorio,JSON.stringify(r,null,2)+"\n",{flag:"wx",mode:0o600});
        console.log(JSON.stringify({status:r.status,lote:r.lote,fingerprint:r.fingerprint,total_funcionarios:r.total_funcionarios,creditados_antes:r.creditados_antes,
            creditados_complemento:r.creditados_complemento,quantidade_novos:r.quantidade_novos,credito_por_funcionario:r.credito_por_funcionario,
            credito_total:r.credito_total,credito_total_geral:r.credito_total_geral,estudantes:r.estudantes,tabelas:r.tabelas,relatorio}));
    } finally { await db.end(); }
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>{console.error(JSON.stringify({status:"NAO_CONFIRMADO",codigo:e.code||(/^[A-Z_]+$/.test(e.message)?e.message:"CONFERIR_EXECUCAO")}));process.exitCode=1;});
module.exports={LOTE,OBS,operacaoId,hashOperacao,planejar,snapshot,creditar};
