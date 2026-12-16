// ═══════════════════════════════════════════════════════════════
// FAV Sistema v2 — Backend Google Apps Script (ARQUIVO ÚNICO)
// Repositório: favbalanca-ai/PESAGEM-v2
// ⚠️ Este é o ÚNICO arquivo .gs principal do projeto (além de Painel.gs).
//
// ⚠️ SEGREDOS: os valores abaixo foram substituídos por PLACEHOLDERS antes
//    de versionar. Preencha com os valores reais no editor do Apps Script
//    (NÃO commite os valores reais — TOKEN_SECRET deve ser igual ao TOKEN
//    do index.html / sw.js).
// ═══════════════════════════════════════════════════════════════
var PLANILHA_ID  = "<<<ID_DA_PLANILHA>>>";
var DRIVE_ID     = "<<<ID_DA_PASTA_DRIVE>>>";
var TOKEN_SECRET = "<<<TOKEN_SECRETO>>>";   // deve ser igual ao TOKEN do app

// ── NFA: IDs de pasta e emitentes ────────────────────────────
var DRIVE_PASTA_NFA   = "<<<ID_DA_PASTA_NFA>>>";
var FAV_WA_ESCRITORIO = "<<<DDI_DDD_NUMERO>>>";

// CPF/IE são dados sensíveis — preencha no editor do Apps Script.
// JOVANE2 é a 2ª inscrição do Jovane: MESMA pessoa (mesmo nome e CPF do
// JOVANE), inscrição estadual diferente. Cada chave vira uma pasta própria no
// arquivo fiscal do Drive, então as notas das duas inscrições não se misturam.
var EMITENTES = {
  "JOVANE":  { nome: "<<<NOME EMITENTE 1>>>", ie: "<<<IE_1>>>", cpf: "<<<CPF_1>>>" },
  "JOVANE2": { nome: "<<<NOME EMITENTE 1>>>", ie: "001170997.00-06", cpf: "<<<CPF_1>>>" },
  "JOAQUIM": { nome: "<<<NOME EMITENTE 2>>>", ie: "<<<IE_2>>>", cpf: "<<<CPF_2>>>" },
  "TAIS":    { nome: "<<<NOME EMITENTE 3>>>", ie: "<<<IE_3>>>", cpf: "<<<CPF_3>>>" },
  "JOAO":    { nome: "<<<NOME EMITENTE 4>>>", ie: "<<<IE_4>>>", cpf: "<<<CPF_4>>>" }
};

/* Opcional, e recomendado: propriedade do script EMITENTES com o mesmo
   conteúdo em JSON. Assim os nomes/IE/CPF ficam fora do código e não se
   perdem quando o Code.gs é colado de novo — o esquecimento desse bloco faz a
   nota sair com "<<<NOME EMITENTE 1>>>" no lugar do emitente.
   {"JOVANE":{"nome":"...","ie":"...","cpf":"..."}, "JOAQUIM":{...}}
   Sem a propriedade, vale a tabela acima. */
(function(){
  try{
    var j=PropertiesService.getScriptProperties().getProperty("EMITENTES");
    if(!j) return;
    var o=JSON.parse(j);
    if(o && typeof o==="object" && Object.keys(o).length) EMITENTES=o;
  }catch(e){ Logger.log("propriedade EMITENTES ignorada: "+e.message); }
})();

/* ══ LOGIN E SESSÃO ════════════════════════════════════════════
   O app é um arquivo público (GitHub Pages): tudo que estiver nele, qualquer
   um lê — inclusive as senhas e a chave da planilha, que era o que havia até
   aqui. Agora a conferência de senha acontece AQUI, e a lista de usuários fica
   nas Propriedades do Script, que não são públicas nem versionadas.

   Propriedade USUARIOS (Extensões → Apps Script → Configurações → Propriedades):
   {"RAFAEL":{"senha":"trocar","nome":"Rafael","nivel":"op","bal":1},
    "JOVANE":{"senha":"trocar","nome":"Jovane","nivel":"admin","bal":0}}
   Propriedade SEGREDO_SESSAO: qualquer texto longo e aleatório.

   A sessão devolvida é assinada (HMAC) e tem validade: o app guarda e manda em
   vez da chave fixa. Ninguém consegue forjar uma sem o segredo. */
var SESSAO_DIAS = 30;
/* Versão deste servidor, devolvida no ping e ao abrir a URL do script.
   Colar o código novo e SALVAR não troca o que o app usa: a implantação
   continua servindo a versão antiga até alguém fazer Implantar → Gerenciar
   implantações → ✏️ → "Nova versão". Sem um número, isso só aparecia como
   "o botão novo não funciona". Agora o app compara e avisa. Suba este número
   sempre que o app passar a depender de algo novo daqui. */
var VERSAO_SERVIDOR = 206;
/* A chave fixa (TOKEN_SECRET) NÃO abre mais a planilha. Ela ficou meses
   publicada no sw.js do GitHub Pages — qualquer pessoa que abrisse o arquivo
   tinha a URL e a chave, e com as duas lia e escrevia na planilha. Só sessão
   assinada vale. Todos os aparelhos já entram por login desde o v169. */
var PERMITIR_TOKEN_ANTIGO = false;

/* ── Trava contra tentativa de senha em série ───────────────────
   A URL do script é pública por natureza (o app roda no GitHub Pages), então
   a tela de login é alcançável por qualquer um. Cinco erros seguidos no mesmo
   usuário travam esse usuário por 15 minutos. Senha certa zera o contador. */
var LOGIN_MAX_ERROS = 5, LOGIN_TRAVA_MIN = 15;
function _loginErros(u){ try{ return Number(CacheService.getScriptCache().get("login_err_"+u)||0); }catch(e){ return 0; } }
function _loginRegistrarErro(u){
  try{
    var c=CacheService.getScriptCache(), n=_loginErros(u)+1;
    c.put("login_err_"+u, String(n), LOGIN_TRAVA_MIN*60);
    return n;
  }catch(e){ return 0; }
}
function _loginLimpar(u){ try{ CacheService.getScriptCache().remove("login_err_"+u); }catch(e){} }

function _props(){ return PropertiesService.getScriptProperties(); }
function _usuarios(){ try{ return JSON.parse(_props().getProperty("USUARIOS")||"{}"); }catch(e){ return {}; } }
function _segredoSessao(){ return _props().getProperty("SEGREDO_SESSAO")||TOKEN_SECRET; }
function _assinarSessao(txt){
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(txt,_segredoSessao()));
}
function loginUsuario(usuario,senha){
  var u=s(usuario).trim().toUpperCase();
  var lista=_usuarios();
  if(!u) return {ok:false,erro:"Informe o usuário"};
  var chaves=Object.keys(lista);
  if(!chaves.length) return {ok:false,erro:"Nenhum usuário cadastrado no servidor — configure a propriedade USUARIOS no Apps Script"};
  var us=lista[u];
  if(_loginErros(u)>=LOGIN_MAX_ERROS)
    return {ok:false,erro:"Usuário travado por "+LOGIN_TRAVA_MIN+" min após muitas tentativas erradas"};
  if(!us || String(us.senha)!==String(senha)){
    // nome 'erros', não 'n': 'n' é o ajudante numérico usado logo abaixo
    var erros=_loginRegistrarErro(u);
    var restam=Math.max(0,LOGIN_MAX_ERROS-erros);
    return {ok:false,erro:"Usuário ou senha incorretos"+(restam&&restam<=2?" ("+restam+" tentativa(s) antes de travar)":"")};
  }
  if(us.ativo===false) return {ok:false,erro:"Usuário desativado"};
  _loginLimpar(u);
  var exp=new Date().getTime()+SESSAO_DIAS*86400000;
  var corpo=u+"|"+exp;
  return {ok:true, sessao:corpo+"|"+_assinarSessao(corpo), expira:exp,
          usuario:u, nome:s(us.nome)||u, nivel:s(us.nivel)||"op", bal:n(us.bal)||0,
          perm:us.perm||null};
}
// Devolve o usuário da sessão, ou null se for inválida/vencida/adulterada
function _usuarioDaSessao(t){
  var p=s(t).split("|");
  if(p.length!==3) return null;
  if(_assinarSessao(p[0]+"|"+p[1])!==p[2]) return null;
  if(Number(p[1])<new Date().getTime()) return null;
  return p[0];
}
/* O app manda a sessão no MESMO campo 'token' que já usava — assim nenhuma das
   dezenas de chamadas precisou mudar, e aparelho velho segue funcionando. */
function _autorizado(d){
  var t=s(d.sessao||d.token);
  if(_usuarioDaSessao(t)) return true;
  if(PERMITIR_TOKEN_ANTIGO && t===TOKEN_SECRET) return true;
  return false;
}

// ── Helpers ──────────────────────────────────────────────────
function resposta(obj){return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);}
function s(v){return v!=null?String(v):"";}
// Nº de contrato normalizado ("CS-15", "cs 15", "CS15" → "CS15")
function _ctKey(v){return String(v==null?"":v).toUpperCase().replace(/[^A-Z0-9]/g,"");}
function n(v){return parseFloat(v)||0;}
function b(v){return v===true||v==="Sim"||v==="sim";}
function fmtD(v){if(!v)return"";if(v instanceof Date)return Utilities.formatDate(v,Session.getScriptTimeZone(),"dd/MM/yyyy");return s(v);}
function fmtH(v){if(!v)return"";if(v instanceof Date)return Utilities.formatDate(v,Session.getScriptTimeZone(),"HH:mm");var t=s(v);return t.length>5?t.substring(0,5):t;}
function fmtDH(v){if(!v)return"";if(v instanceof Date)return Utilities.formatDate(v,Session.getScriptTimeZone(),"dd/MM/yyyy HH:mm:ss");return s(v);}
function agora(){return Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd/MM/yyyy HH:mm:ss");}

// ── doGet ────────────────────────────────────────────────────
/* doGet só diz "estou de pé". Antes devolvia a lista de contratos (nomes,
   CNPJ, preços) e os dados da nota para quem abrisse a URL com ?action= —
   sem senha nenhuma. Nada no app nem na extensão usava isso. */
function doGet(e){
  var result={ok:true,msg:"FAV v2 ativo!",versao:VERSAO_SERVIDOR,ts:agora()};
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

// ── doPost ───────────────────────────────────────────────────
function doPost(e){
  try{
    if(!e||!e.postData)return resposta({ok:true});
    var d=JSON.parse(e.postData.contents);

    /* Extensão Chrome (NFA e XML). Entravam SEM token: com a URL pública,
       qualquer um registrava nota falsa na planilha e no Drive. O app passa a
       sessão para a extensão junto com os dados da nota (campo 'sessao'), e
       ela manda de volta como 'token'. Extensão antiga cai aqui com mensagem
       clara em vez de "ação desconhecida". */
    if(d.action==="processarNFA" || d.action==="arquivarXMLnfa"){
      if(!_autorizado(d)) return resposta({ok:false,erro:"Sessão inválida — abra a emissão de novo pelo app (extensão 7.20 ou mais nova)"});
      return resposta(d.action==="processarNFA" ? processarNFA(d) : arquivarXMLnfa(d));
    }

    // Login: é o que ENTREGA a sessão, então não pode exigir sessão
    if(d.acao==="login") return resposta(loginUsuario(d.usuario,d.senha));
    // Ping: só diz que o servidor respondeu. Liberado para o Diagnóstico
    // funcionar na tela de login, antes de existir sessão.
    if(d.acao==="ping")  return resposta({ok:true,msg:"online",versao:VERSAO_SERVIDOR,ts:agora()});

    // Rotas autenticadas
    if(!_autorizado(d))return resposta({ok:false,erro:"Sessão inválida ou expirada — entre de novo no app"});
    if(d.acao==="salvar")             return resposta(salvarPesagem(d.ordem));
    if(d.acao==="atualizar")          return resposta(atualizarPesagem(d.ordem));
    if(d.acao==="listar")             return resposta(listarPesagens());
    if(d.acao==="autorizarNFA")       return resposta(autorizarNFA(d.ticket_id,d.por)); // [NFA-AUTORIZACAO]
    if(d.acao==="salvarContrato")     return resposta(salvarContrato(d.contrato));
    if(d.acao==="listarContratos")    return resposta(listarContratos());
    if(d.acao==="delContrato")        return resposta(delContrato(d.num));
    if(d.acao==="liberarContrato")    return resposta(liberarContrato(d.id,d.liberado,d.por));
    if(d.acao==="arquivarContrato")   return resposta(arquivarContrato(d.id,d.arquivar,d.por));
    if(d.acao==="contratoSemNF")      return resposta(contratoSemNF(d.id,d.sem_nf,d.por));
    if(d.acao==="ticketSemNF")        return resposta(ticketSemNF(d.ticket_id,d.valor,d.por));
    if(d.acao==="salvarFoto")         return resposta(salvarFoto(d.dados,"Fotos"));
    if(d.acao==="salvarRecepcao")     return resposta(salvarRecepcao(d.rec));
    if(d.acao==="listarRecepcoes")    return resposta(listarRecepcoes());
    if(d.acao==="salvarFotoRec")      return resposta(salvarFoto(d.dados,"Recepcao"));
    if(d.acao==="salvarTalhao")       return resposta(salvarTalhao(d.talhao));
    if(d.acao==="listarTalhoes")      return resposta(listarTalhoes());
    if(d.acao==="delTalhao")          return resposta(delTalhao(d.cod));
    if(d.acao==="listarPermissoes")   return resposta(listarPermissoes());
    if(d.acao==="salvarPermissoes")   return resposta(salvarPermissoes(d.permissoes));
    if(d.acao==="listarEstoque")      return resposta(listarEstoque());
    if(d.acao==="recalcularEstoque")  return resposta(recalcularEstoque());
    if(d.acao==="recalcularContratos")return resposta(recalcularVolumeContratos());
    if(d.acao==="verDuplicadas")      return resposta(verificarPesagensDuplicadas());
    if(d.acao==="juntarDuplicadas")   return resposta(juntarPesagensDuplicadas());
    if(d.acao==="consolidarPastas")   return resposta(consolidarPastasDrive());
    if(d.acao==="enviarDocsTicket")   return resposta(enviarDocsTicket(d.dados||{}));
    if(d.acao==="baixarDocsTicket")   return resposta(baixarDocsTicket(d.dados||{}));
    if(d.acao==="arquivarXMLnfa")     return resposta(arquivarXMLnfa(d.dados||{}));
    if(d.acao==="registrarNFmanual")  return resposta(registrarNFmanual(d.dados||{}));
    if(d.acao==="auditLog")           return resposta(registrarAudit(d.log));
    if(d.acao==="assinaturaUrl")      return resposta(registrarAssinaturaUrl(d.dados||{}));
    if(d.acao==="ordemUrl")           return resposta(registrarOrdemUrl(d.dados||{}));
    if(d.acao==="recuperarAssinaturas") return resposta(recuperarAssinaturas(d.inicio,d.limite));
    if(d.acao==="arquivarNFAsPesagem") return resposta(arquivarNFAsNasPesagens(d.inicio,d.limite));
    if(d.acao==="lerDisplay")         return resposta(lerDisplay(d.frames,d.contexto));
    if(d.acao==="lerPlaca")           return resposta(lerPlaca(d.frame));
    if(d.acao==="lerDocumento")       return resposta(lerDocumento(d.frame,d.tipo));
    if(d.acao==="lerTransportadora")  return resposta(lerTransportadora(d.frame));
    if(d.acao==="testarIA")           return resposta(testarIAapi());
    // NFA via app
    if(d.acao==="salvarContratoNFA")  return resposta(salvarContratoNFA(d.dados));
    if(d.acao==="listarContratosNFA") return resposta(listarContratosNFA(d.filtros||{}));
    if(d.acao==="montarDadosNFA")     return resposta(montarDadosNFA(d.ticket_id,d.contrato_id));
    return resposta({ok:false,erro:"Acao desconhecida: "+d.acao});
  // Nunca devolver {ok:false} sem motivo: quando err não é um Error comum
  // (autorização pendente, por exemplo), err.message vem vazio, o JSON sai sem
  // o campo e o app só conseguia dizer "Servidor recusou: erro".
  }catch(err){
    var m="";
    try{ m=(err&&(err.message||err.toString()))||""; }catch(e2){ m=""; }
    if(!m) m="erro sem mensagem no script — normalmente é autorização pendente: abra o Apps Script, execute uma função e aceite as permissões";
    return resposta({ok:false,erro:m});
  }
}

// ═══════════════════════════════════════════════════════════════
// MÓDULO NFA — Contratos e Emissão
// ═══════════════════════════════════════════════════════════════
// ── ABA ÚNICA "Contratos" — contrato completo (carregamento + NFA) ──
var ABA_CONTRATOS = "Contratos";
var ABA_CONTRATOS_NFA = "Contratos"; // alias compat

var COL = {
  ID:1, EMITENTE:2, TIPO_NOTA:3,
  DEST_IE:4, DEST_CNPJ:5, DEST_NOME:6, DEST_EMAIL:7, DEST_WA:8,
  GRUPO:9, TIPO_OP:10, PRODUTO:11, UNIDADE:12,
  VALOR_UNIT:13, VOL_TOTAL:14, VOL_ENTREGUE:15, SALDO:16,
  SAFRA:17, ORIGEM:18, RESP_FRETE:19, INFO_COMP:20,
  BALANCA:21,
  WA_CLASSIFICADOR:22, WA_COMPRADOR:23, EMAIL_CLASSIFICADOR:24, EMAIL_COMPRADOR:25,
  STATUS:26, CRIADO_EM:27, OBS:28, DISP_LEGAL:29,
  LIBERADO:30,  // "Sim"/"Nao" — Adm libera o contrato para carregamento
  SEM_NF:31     // "Sim" — venda sem nota fiscal: as cargas deste contrato não aguardam NF
};
// Aba Pesagem: 32 = Sem_NF ("Sim" sem nota · "Nao" exige nota mesmo em contrato sem nota · vazio = segue o contrato)
//              33 = quem marcou e quando
var PES_COL_SEM_NF = 32, PES_COL_SEM_NF_POR = 33;
var NUM_COLS_CONTRATO = 29;

// Monta linha completa de 28 colunas
function montarLinhaContrato(d, volEntregue, criadoEm, status){
  var row=new Array(NUM_COLS_CONTRATO).fill("");
  row[COL.ID-1]=s(d.id);
  row[COL.EMITENTE-1]=s(d.emitente);
  row[COL.TIPO_NOTA-1]=s(d.tipo_nota||"NORMAL");
  row[COL.DEST_IE-1]=s(d.destinatario_ie);
  row[COL.DEST_CNPJ-1]=s(d.destinatario_cnpj);
  row[COL.DEST_NOME-1]=s(d.destinatario_nome);
  row[COL.DEST_EMAIL-1]=s(d.destinatario_email);
  row[COL.DEST_WA-1]=s(d.destinatario_whatsapp);
  row[COL.GRUPO-1]=s(d.grupo_produto);
  row[COL.TIPO_OP-1]=s(d.tipo_operacao);
  row[COL.PRODUTO-1]=s(d.produto);
  row[COL.UNIDADE-1]=s(d.unidade||"KG");
  row[COL.VALOR_UNIT-1]=n(d.valor_unitario);
  row[COL.VOL_TOTAL-1]=n(d.volume_total);
  row[COL.VOL_ENTREGUE-1]=volEntregue;
  row[COL.SALDO-1]=n(d.volume_total)-volEntregue;
  row[COL.SAFRA-1]=s(d.safra);
  row[COL.ORIGEM-1]=s(d.origem_mercadoria);
  row[COL.RESP_FRETE-1]=s(d.responsavel_frete);
  row[COL.INFO_COMP-1]=s(d.info_complementar);
  row[COL.BALANCA-1]=d.balanca!=null&&d.balanca!==""?n(d.balanca):"";
  row[COL.WA_CLASSIFICADOR-1]=s(d.wa_classificador||"");
  row[COL.WA_COMPRADOR-1]=s(d.wa_comprador||"");
  row[COL.EMAIL_CLASSIFICADOR-1]=s(d.email_classificador||"");
  row[COL.EMAIL_COMPRADOR-1]=s(d.email_comprador||"");
  row[COL.STATUS-1]=status;
  row[COL.CRIADO_EM-1]=criadoEm;
  row[COL.OBS-1]=s(d.obs||"");
  row[COL.DISP_LEGAL-1]=s(d.dispositivo_legal||"");
  return row;
}

// Converte uma linha (array) em objeto contrato
function linhaParaContrato(r, idx){
  return {
    id:s(r[COL.ID-1]), emitente:s(r[COL.EMITENTE-1]), tipo_nota:s(r[COL.TIPO_NOTA-1]),
    destinatario_ie:s(r[COL.DEST_IE-1]), destinatario_cnpj:s(r[COL.DEST_CNPJ-1]), destinatario_nome:s(r[COL.DEST_NOME-1]),
    destinatario_email:s(r[COL.DEST_EMAIL-1]), destinatario_whatsapp:s(r[COL.DEST_WA-1]),
    grupo_produto:s(r[COL.GRUPO-1]), tipo_operacao:s(r[COL.TIPO_OP-1]), produto:s(r[COL.PRODUTO-1]), unidade:s(r[COL.UNIDADE-1]),
    valor_unitario:n(r[COL.VALOR_UNIT-1]), volume_total:n(r[COL.VOL_TOTAL-1]), volume_entregue:n(r[COL.VOL_ENTREGUE-1]), saldo:n(r[COL.SALDO-1]),
    safra:s(r[COL.SAFRA-1]), origem_mercadoria:s(r[COL.ORIGEM-1]), responsavel_frete:s(r[COL.RESP_FRETE-1]),
    info_complementar:s(r[COL.INFO_COMP-1]), balanca:n(r[COL.BALANCA-1])||1,
    wa_classificador:s(r[COL.WA_CLASSIFICADOR-1]), wa_comprador:s(r[COL.WA_COMPRADOR-1]),
    email_classificador:s(r[COL.EMAIL_CLASSIFICADOR-1]), email_comprador:s(r[COL.EMAIL_COMPRADOR-1]),
    status:s(r[COL.STATUS-1]),
    criado_em:fmtDH(r[COL.CRIADO_EM-1]), obs:s(r[COL.OBS-1]),
    dispositivo_legal:s(r[COL.DISP_LEGAL-1]),
    liberado:(s(r[COL.LIBERADO-1])==="Sim"),
    sem_nf:(s(r[COL.SEM_NF-1])==="Sim"),
    arquivado:(s(r[COL.STATUS-1])==="Arquivado"), linha:idx
  };
}

/* ── LIBERAÇÃO PARA CARREGAMENTO ────────────────────────────────
   O Adm libera o contrato; o operador só enxerga os liberados na
   hora de registrar a pesagem. Coluna 30 da aba Contratos. */
function _garantirColunaLiberado(aba){
  if(aba.getMaxColumns()<COL.LIBERADO)
    aba.insertColumnsAfter(aba.getMaxColumns(), COL.LIBERADO-aba.getMaxColumns());
  if(!s(aba.getRange(1,COL.LIBERADO).getValue()))
    aba.getRange(1,COL.LIBERADO).setValue("Liberado")
      .setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
}
function liberarContrato(id, liberado, por){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName(ABA_CONTRATOS);
    if(!aba||aba.getLastRow()<2) return{ok:false,erro:"Aba de contratos não encontrada"};
    _garantirColunaLiberado(aba);
    var ids=aba.getRange(2,COL.ID,aba.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){
      if(s(ids[i][0])===s(id)){
        var row=i+2;
        aba.getRange(row,COL.LIBERADO).setValue(b(liberado)?"Sim":"Nao");
        if(s(por)) aba.getRange(row,COL.OBS).setValue(
          s(aba.getRange(row,COL.OBS).getValue()).replace(/\s*\[(lib|bloq)\..*?\]$/i,"") +
          " ["+(b(liberado)?"lib":"bloq")+". "+s(por)+" "+agora()+"]");
        return{ok:true,id:s(id),liberado:b(liberado)};
      }
    }
    return{ok:false,erro:"Contrato não encontrado: "+id};
  }catch(e){return{ok:false,erro:e.message};}
}

// Garante que a aba tem a coluna (e o título dela) antes de gravar
function _garantirColuna(aba,col,titulo){
  if(aba.getMaxColumns()<col) aba.insertColumnsAfter(aba.getMaxColumns(), col-aba.getMaxColumns());
  if(!s(aba.getRange(1,col).getValue()))
    aba.getRange(1,col).setValue(titulo).setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
}
function _linhaDoContrato(aba,id){
  if(!aba||aba.getLastRow()<2) return -1;
  var ids=aba.getRange(2,COL.ID,aba.getLastRow()-1,1).getValues();
  for(var i=0;i<ids.length;i++) if(s(ids[i][0])===s(id)) return i+2;
  return -1;
}
function _marcaObsContrato(aba,row,marca,por){
  if(!s(por)) return;
  var re=new RegExp("\\s*\\[("+marca+")\\..*?\\]","gi");
  aba.getRange(row,COL.OBS).setValue(s(aba.getRange(row,COL.OBS).getValue()).replace(re,"")+
    " ["+marca.split("|")[0]+". "+s(por)+" "+agora()+"]");
}

/* ── ARQUIVO DE CONTRATOS ───────────────────────────────────────
   Contrato terminado sai da frente: o status vira "Arquivado" e as telas do
   app o guardam numa seção recolhida. Nada é apagado — as cargas dele seguem
   contando como vendidas no estoque, as notas continuam emitíveis pelo
   ticket e o Adm pode trazer o contrato de volta.
   Arquivar também BLOQUEIA o contrato para carregamento: contrato guardado
   não pode aparecer para o operador escolher na balança. Ao desarquivar ele
   volta bloqueado; liberar de novo é uma decisão à parte. */
/* Se a coluna Status virou lista suspensa na planilha (Ativo/Inativo), o
   Sheets recusa "Arquivado" e a gravação inteira falhava. Tira a regra só
   daquela célula e grava. */
function _gravarStatusContrato(aba,row,valor){
  var cel=aba.getRange(row,COL.STATUS);
  try{ cel.setValue(valor); }
  catch(e){
    try{ cel.clearDataValidations(); }catch(e2){}
    cel.setValue(valor);
  }
}
function arquivarContrato(id,arquivar,por){
  try{
    var aba=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName(ABA_CONTRATOS);
    var row=_linhaDoContrato(aba,id);
    if(row<0) return{ok:false,erro:"Contrato não encontrado: "+id};
    var arq=b(arquivar);
    var atual=s(aba.getRange(row,COL.STATUS).getValue());
    if(arq && (atual==="Inativo"||atual==="Nao")) return{ok:false,erro:"Contrato excluído não vai para o arquivo"};
    _gravarStatusContrato(aba,row,arq?"Arquivado":"Ativo");
    if(arq){ _garantirColunaLiberado(aba); aba.getRange(row,COL.LIBERADO).setValue("Nao"); }
    _marcaObsContrato(aba,row,arq?"arq|desarq":"desarq|arq",por);
    return{ok:true,id:s(id),arquivado:arq};
  }catch(e){return{ok:false,erro:e.message};}
}

/* ── VENDA SEM NOTA FISCAL ──────────────────────────────────────
   Carga finalizada fica "aguardando NFA" até a nota sair. Venda que não vai
   ter nota ficava nessa fila para sempre, misturada com as que faltam de
   verdade. Dois jeitos de dizer que não haverá nota:
   - no CONTRATO (coluna 31): todas as cargas dele deixam de aguardar NF;
   - no TICKET (coluna 32 da aba Pesagem): "Sim" tira só aquela carga da
     fila; "Nao" faz o contrário — exige nota de uma carga cujo contrato é
     sem nota. Vazio segue o contrato.
   É só uma marca: nada impede emitir a nota depois, e nota registrada vale
   mais que a marca. */
function contratoSemNF(id,semNF,por){
  try{
    var aba=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName(ABA_CONTRATOS);
    var row=_linhaDoContrato(aba,id);
    if(row<0) return{ok:false,erro:"Contrato não encontrado: "+id};
    _garantirColuna(aba,COL.SEM_NF,"Sem_NF");
    aba.getRange(row,COL.SEM_NF).setValue(b(semNF)?"Sim":"");
    _marcaObsContrato(aba,row,b(semNF)?"sem NF|com NF":"com NF|sem NF",por);
    return{ok:true,id:s(id),sem_nf:b(semNF)};
  }catch(e){return{ok:false,erro:e.message};}
}
function ticketSemNF(ticket_id,valor,por){
  try{
    var v=s(valor); if(v==="true") v="Sim";
    if(v!=="Sim" && v!=="Nao") v="";
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh||sh.getLastRow()<2) return{ok:false,erro:"Sem pesagens"};
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues(), achou=false;
    _garantirColuna(sh,PES_COL_SEM_NF,"Sem_NF");
    _garantirColuna(sh,PES_COL_SEM_NF_POR,"Sem_NF_Por");
    for(var i=0;i<ids.length;i++){
      if(s(ids[i][0])!==s(ticket_id)) continue;      // sem break: pega também linha em dobro
      sh.getRange(i+2,PES_COL_SEM_NF,1,2).setValues([[v, v?(s(por)+" "+agora()).trim():""]]);
      achou=true;
    }
    if(!achou) return{ok:false,erro:"Ticket não encontrado: "+ticket_id};
    return{ok:true,ticket_id:s(ticket_id),valor:v};
  }catch(e){return{ok:false,erro:e.message};}
}

// ── Listar Contratos NFA ─────────────────────────────────────
function listarContratosNFA(filtros){ return listarContratosUnico(filtros); }

// ── Salvar Contrato NFA ──────────────────────────────────────
function salvarContratoNFA(dados){ return salvarContratoUnico(dados); }

// ── Atualizar volume entregue no contrato NFA ────────────────
// Peso em kg de um item da NFA, conforme a unidade do contrato.
// T → ×1000 · SC → × peso do saco (60 kg, ou o nº que vier no nome: "SC 40 KG") · KG → direto
function pesoKgProdutoNFA(p){
  var q=n(p.quantidade), u=s(p.unidade).toUpperCase(), nome=s(p.produto).toUpperCase();
  if(u==="T"||u==="TON"||u==="TONELADA") return q*1000;
  if(u.indexOf("SC")===0||u.indexOf("SACA")===0){
    var m=nome.match(/\bSC\s*(\d{2,3})\s*KG/);
    return q*(m?parseInt(m[1],10):60);
  }
  return q; // KG
}

function atualizarVolumeContratoNFA(contrato_id,sacas){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName(ABA_CONTRATOS);
    if(!aba) return{ok:false,erro:"Aba não encontrada"};
    var dados=aba.getDataRange().getValues();
    for(var i=1;i<dados.length;i++){
      if(s(dados[i][COL.ID-1])===s(contrato_id)){
        var entregue=n(dados[i][COL.VOL_ENTREGUE-1])+n(sacas);
        var total=n(dados[i][COL.VOL_TOTAL-1]);
        var saldo=total-entregue;
        aba.getRange(i+1,COL.VOL_ENTREGUE,1,2).setValues([[entregue,saldo]]);
        // contrato já guardado no arquivo continua arquivado
        if(saldo<=0 && s(dados[i][COL.STATUS-1])!=="Arquivado") aba.getRange(i+1,COL.STATUS).setValue("Encerrado");
        return{ok:true,entregue:entregue,saldo:saldo};
      }
    }
    return{ok:false,erro:"Contrato não encontrado: "+contrato_id};
  }catch(e){return{ok:false,erro:e.message};}
}

// ── Montar dados para NFA ────────────────────────────────────
function montarDadosNFA(ticket_id,contrato_id){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var shP=ss.getSheetByName("Pesagem");
    var ticket=null;
    if(shP&&shP.getLastRow()>1){
      var hdrs=shP.getRange(1,1,1,shP.getLastColumn()).getValues()[0];
      var rows=shP.getRange(2,1,shP.getLastRow()-1,shP.getLastColumn()).getValues();
      for(var i=0;i<rows.length;i++){
        if(s(rows[i][0])===s(ticket_id)){
          ticket={};
          hdrs.forEach(function(h,j){ticket[h]=rows[i][j];});
          break;
        }
      }
    }
    if(!ticket) return{ok:false,erro:"Ticket não encontrado: "+ticket_id};

    // Contrato: usa o vínculo do ticket (Num_Ordem) se contrato_id não vier
    var idContrato = contrato_id || s(ticket["Num_Ordem"]);
    if(!idContrato) return{ok:false,erro:"Ticket sem contrato vinculado"};

    var res=listarContratosUnico({});
    var contrato=(res.contratos||[]).find(function(c){return c.id===idContrato;});
    if(!contrato) return{ok:false,erro:"Contrato não encontrado: "+idContrato};

    var emit=EMITENTES[contrato.emitente]||{nome:contrato.emitente,ie:"",cpf:""};
    var pesoLiqKg=n(ticket["Carga_t"]||ticket["cargaLiquida"]||0)*1000;
    var pesoBrKg=n(ticket["Bruto_t"]||ticket["pesoBruto"]||0)*1000;

    // ── Quantidade deste ticket (KG ou cabeças, conforme tipo de nota) ──
    var qtdTicket = contrato.tipo_nota==="GADO"
      ? n(ticket["Cabecas"]||ticket["qtdCabecas"]||1)
      : Math.round(pesoLiqKg);

    // ── Saldo do contrato APÓS descontar este ticket ──
    var saldoAtual   = n(contrato.volume_total) - n(contrato.volume_entregue);
    var saldoProximo = saldoAtual - qtdTicket;
    var unid = contrato.unidade || "KG";
    function fmtNum(x){ return Number(x).toLocaleString("pt-BR"); }

    // ── Motorista e CPF (vêm do ticket de pesagem) ──
    var motorista = s(ticket["Motorista"]||ticket["motorista"]||"");
    var cpfMot    = s(ticket["CPF"]||ticket["cpf"]||"");

    // ── Informações Complementares da NFA ──
    var infoNFA =
      "CONTRATO: " + contrato.id + "\n" +
      "VOLUME CONTRATO: " + fmtNum(contrato.volume_total) + " " + unid + "\n" +
      "SALDO DO CONTRATO: " + fmtNum(saldoProximo) + " " + unid + "\n" +
      (motorista ? "MOTORISTA: " + motorista + "\n" : "") +
      (cpfMot ? "CPF: " + cpfMot + "\n" : "") +
      (contrato.info_complementar ? contrato.info_complementar : "");
    infoNFA = infoNFA.replace(/\n+$/,""); // remove quebras sobrando no fim

    var nfa={
      emitente:contrato.emitente,emitente_nome:emit.nome,emitente_ie:emit.ie,
      tipo_nota:contrato.tipo_nota||"NORMAL",
      destinatario_ie:contrato.destinatario_ie,
      destinatario_cnpj:contrato.destinatario_cnpj,
      destinatario_nome:contrato.destinatario_nome,
      destinatario_email:contrato.destinatario_email,
      destinatario_whatsapp:contrato.destinatario_whatsapp,
      transportadora_cnpj:s(ticket["Transp_CNPJ"]||ticket["transpCnpj"]||ticket["CNPJ_Transp"]||""),
      transportadora_nome:s(ticket["Transp_Nome"]||ticket["transpNome"]||""),
      placa:s(ticket["Placa"]||ticket["placa"]||""),
      uf_veiculo:s(ticket["Estado"]||ticket["estado"]||"GO"),
      municipio_veiculo:s(ticket["Municipio"]||ticket["municipio"]||""),
      data_transporte:fmtD(ticket["Data"]||ticket["dataEntrada"]||new Date()),
      peso_bruto_kg:String(Math.round(pesoBrKg)),
      peso_liquido_kg:String(Math.round(pesoLiqKg)),
      origem_mercadoria:contrato.origem_mercadoria,
      responsavel_frete:contrato.responsavel_frete,
      produtos:[{
        grupo:contrato.grupo_produto,
        tipo_operacao:contrato.tipo_operacao,
        dispositivo_legal:contrato.dispositivo_legal||"",
        produto:contrato.produto,
        unidade:contrato.unidade||"KG",
        quantidade:contrato.tipo_nota==="GADO"
          ? String(n(ticket["Cabecas"]||ticket["qtdCabecas"]||1))
          : String(Math.round(pesoLiqKg)),
        valor_unitario:String(contrato.valor_unitario),
        obs:""
      }],
      info_complementar:infoNFA,
      ticket_id:ticket_id,
      contrato_id:idContrato
    };
    return{ok:true,nfa:nfa};
  }catch(e){return{ok:false,erro:e.message};}
}

// ── [NFA-AUTORIZACAO] Autorizar emissão da NFA (gravado na aba Pesagem) ──
// Colunas 28/29/30 da aba "Pesagem": NFA_Autorizada | NFA_Autorizada_Por | NFA_Autorizada_Em
function autorizarNFA(ticket_id, por){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var sh=ss.getSheetByName("Pesagem");
    if(!sh||sh.getLastRow()<2) return {ok:false,erro:"Sem pesagens"};
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){
      if(s(ids[i][0])===s(ticket_id)){
        var row=i+2;
        sh.getRange(row,28).setValue("Sim");
        sh.getRange(row,29).setValue(s(por));
        sh.getRange(row,30).setValue(agora());
        return {ok:true};
      }
    }
    return {ok:false,erro:"Ticket não encontrado: "+ticket_id};
  }catch(e){return {ok:false,erro:e.message};}
}

// ── Processar NFA pós-emissão ────────────────────────────────
function processarNFA(payload){
  try{
    var pdf_base64=payload.pdf_base64;
    var emitente=s(payload.emitente);
    var emitente_nome=s(payload.emitente_nome);
    var dest_nome=s(payload.destinatario_nome);
    var dest_email=s(payload.destinatario_email);
    var dest_wa=s(payload.destinatario_whatsapp);
    var ticket_id=s(payload.ticket_id);
    var contrato_id=s(payload.contrato_id);
    var produtos=payload.produtos||[];

    /* Nenhuma nota é registrada sem número de verdade.
       Antes, não achando o número, era inventado um "T"+relógio. Isso escondia
       o problema de verdade: o PDF capturado às vezes NÃO é a nota — é a tela
       do formulário da SEFAZ, que não tem número nenhum. A nota ia para o
       Drive e para a planilha com um número que não existe, e só se descobria
       depois, abrindo o arquivo. Agora, sem número, nada é gravado e quem
       chamou recebe o motivo. */
    var numero_nfa=s(payload.numero_nfa)||extrairNumeroNFA(pdf_base64);
    if(!numero_nfa) return{ok:false,sem_numero:true,
      erro:"Não achei o número da nota — nem na tela da SEFAZ nem dentro do PDF. "+
           "Pode ser que o arquivo capturado não seja a nota (a tela do formulário também vira PDF). "+
           "Registre pelo painel escolhendo o PDF da nota, ou informe o número."};

    var prod0=(produtos[0])||{};
    var driveRes=salvarPDFnfa(pdf_base64,emitente,dest_nome,numero_nfa,
      s(payload.data_transporte),s(prod0.grupo)||s(prod0.produto));
    var drive_url=driveRes.url;
    var nome_arquivo=driveRes.nome;   // numero_nfa já está resolvido acima

    if(dest_email){
      enviarEmailNFA(dest_email,dest_nome,emitente_nome,numero_nfa,drive_url,pdf_base64,nome_arquivo,produtos);
    }

    var msg=montarMsgWA(dest_nome,emitente_nome,numero_nfa,drive_url,produtos);
    var links_wa=[];
    if(dest_wa) links_wa.push(montarLinkWA(dest_wa,msg));
    var msg_int="✅ *NFA Emitida - FAV*\nEmitente: "+emitente_nome+"\nDestinatário: "+dest_nome+"\nTicket: "+ticket_id+"\nContrato: "+contrato_id+"\nDrive: "+drive_url;
    links_wa.push(montarLinkWA(FAV_WA_ESCRITORIO,msg_int));

    // ── Peso desta NFA ──────────────────────────────────────────────
    // A quantidade vem na UNIDADE DO CONTRATO (KG, T, SC 60/40 kg ou CABEÇA),
    // não em kg. Converter antes de somar, senão o peso registrado sai errado
    // (ex.: 682 SC seriam gravadas como 11 sacas).
    var pesoKg=0, qtdCabecas=0, ehCabeca=false;
    produtos.forEach(function(p){
      var u=s(p.unidade).toUpperCase();
      if(u.indexOf("CAB")===0){ ehCabeca=true; qtdCabecas+=n(p.quantidade); }
      else pesoKg+=pesoKgProdutoNFA(p);
    });
    var sacas=Math.round(pesoKg/60);
    // Entregue/saldo do contrato vêm das pesagens finalizadas, não da emissão da
    // nota — senão contaria duas vezes. Gado (cabeças) continua somando aqui.
    if(ehCabeca) atualizarVolumeContratoNFA(contrato_id,qtdCabecas);
    else recalcularVolumeContratos();

    registrarNFAEmitida(ticket_id,contrato_id,emitente,dest_nome,numero_nfa,drive_url,sacas,pesoKg);

    // Guarda a nota TAMBÉM na pasta da pesagem (junto das fotos e do ticket)
    var naPlaca=_arquivarNFAnaPastaDaPlaca(pdf_base64,payload,numero_nfa);
    if(!naPlaca.url){
      /* Segunda tentativa por outro caminho: em vez de reenviar o PDF em
         base64 (que gasta tempo e memória da mesma execução), copia o arquivo
         que ACABOU de ser gravado no arquivo fiscal. A cópia acontece dentro do
         Drive. Também cobre o caso de o robô não ter mandado placa/data. */
      try{
        var alvo=_dadosPesagemDoTicket(ticket_id);
        var p1=(produtos[0])||{};
        var c2=_copiarNFAparaPesagem(drive_url,contrato_id||alvo.contrato,
          s(payload.data_transporte)||alvo.data,s(payload.placa)||alvo.placa,numero_nfa,
          s(p1.grupo)||s(p1.produto));
        if(c2.ok) naPlaca={url:c2.url||"",pasta:c2.pasta||"",erro:""};
        else naPlaca.erro=(naPlaca.erro?naPlaca.erro+" / ":"")+c2.erro;
      }catch(e){ naPlaca.erro=(naPlaca.erro?naPlaca.erro+" / ":"")+e.message; }
    }

    return{ok:true,drive_url:drive_url,numero_nfa:numero_nfa,links_whatsapp:links_wa,
      sacas_registradas:sacas,drive_url_placa:naPlaca.url||"",pasta_url:naPlaca.pasta||"",
      erro_pasta:naPlaca.erro||""};
  }catch(e){
    Logger.log("processarNFA erro: "+e.message);
    return{ok:false,erro:e.message};
  }
}

/* Arquiva a NFA na pasta da PLACA (a mesma pesagem das fotos e do ticket):
   Fotos/<contrato>/<data>_<placa>/NFA-<nº>.pdf
   O arquivo fiscal por EMITENTE/ANO/MÊS continua existindo. */
function _arquivarNFAnaPastaDaPlaca(pdf_base64,payload,numero_nfa){
  try{
    var contrato=s(payload.contrato_id)||"SEM-CONTRATO";
    var placa=s(payload.placa).replace(/[^A-Za-z0-9]/g,"")||"SEM-PLACA";
    var data=s(payload.data_transporte).replace(/\//g,"-")||
             Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd-MM-yyyy");
    /* Registrar a mesma nota duas vezes acontece: a tentativa automática e
       depois a manual, ou uma regravação para trocar um PDF errado. Aqui vale
       sempre o ÚLTIMO: a versão anterior vai para a lixeira (de onde dá para
       voltar) e o arquivo novo entra no lugar. Assim a pasta tem um PDF por
       nota — nunca dois iguais, nunca o errado teimando em ficar. */
    var jaLa=_pastaDaPesagem(contrato,data,placa,false);
    if(jaLa) _aposentarNotaDaPasta(jaLa,numero_nfa);

    var prod=((payload.produtos||[])[0])||{};
    var r=salvarFoto({contrato:contrato,data:data,placa:placa,pesagem:data+"_"+placa,
      tipo:_nomeArquivoNFA(payload.data_transporte,s(prod.grupo)||s(prod.produto),numero_nfa),
      base64:pdf_base64,mime:"application/pdf"},"Fotos");
    return{url:(r&&r.url)||"",pasta:(r&&r.pasta_url)||"",erro:""};
  // Falhar aqui não invalida a nota (ela já está emitida e no arquivo fiscal),
  // mas ficava SÓ no Logger: ninguém via, e a nota simplesmente não aparecia na
  // pasta da pesagem. Agora o motivo volta para quem chamou.
  }catch(e){ Logger.log("arquivar NFA na pasta da pesagem: "+e.message); return{url:"",pasta:"",erro:e.message}; }
}

/* ── Pasta da pesagem no Drive ───────────────────────────────────
   Fotos/<contrato>/<dd-MM-yyyy>_<PLACA> — a mesma das fotos, do ticket, da
   assinatura e da ordem de carregamento. O nome é montado igual ao do app
   (mesma limpeza de caracteres), senão vira pasta nova em vez de achar a que
   já existe. */
function _pastaDaPesagem(contrato,data,placa,criar){
  var ref=s(contrato).replace(/[^a-zA-Z0-9.\-]/g,"")||"SEM-CONTRATO";
  var pl=s(placa).replace(/[^a-zA-Z0-9]/g,"")||"SEM-PLACA";
  var dt=s(data).replace(/\//g,"-");
  if(!dt) return null;
  var chave=(dt+"_"+pl).replace(/[\/\\:*?"<>|]/g,"-");
  var raiz=DriveApp.getFolderById(DRIVE_ID);
  if(criar) return obterOuCriar(obterOuCriar(obterOuCriar(raiz,"Fotos"),ref),chave);
  var pF=_pastaMaisAntiga(raiz,"Fotos"); if(!pF) return null;
  var pC=_pastaMaisAntiga(pF,ref);       if(!pC) return null;
  return _pastaMaisAntiga(pC,chave);
}

/* ── Nome do arquivo da NFA: AAAA.MM.DD.PRODUTO.NUMERO.pdf ──────
   O mesmo nome nos três lugares: no Downloads do computador (quem monta é a
   extensão), na pasta da pesagem e no arquivo fiscal. Procurar uma nota pelo
   número, pela data ou pelo produto funciona igual em qualquer um deles. */
function _pedacoNomeNFA(v,tam){
  var t=s(v);
  try{ t=t.normalize("NFD").replace(/[̀-ͯ]/g,""); }catch(e){}
  return t.toUpperCase().replace(/[^A-Z0-9]+/g,"-").replace(/^-+|-+$/g,"").substring(0,tam||24);
}
/* Reconhece a nota na pasta da pesagem pelos DOIS nomes: o novo
   (2026.10.23.SOJA.28512778.pdf) e o antigo (NFA-28512778.pdf), que continua
   nas pastas das notas já arquivadas. */
function _ehArquivoNFA(nome){
  var n=s(nome);
  return /^NFA/i.test(n) || /^\d{4}\.\d{2}\.\d{2}\..+\.\d{4,}\.(pdf|xml)$/i.test(n);
}
/* Que documento da nota é este arquivo: "NFA" (PDF), "XML", "TICKET" ou "".
   Um ticket pode ter DUAS notas (carga acima do limite de uma nota): cada
   uma com seu PDF e seu XML, todos na mesma pasta. */
function _tipoDoc(nome){
  var n=s(nome);
  if(/^TICKET/i.test(n)) return "TICKET";
  if(!_ehArquivoNFA(n)) return "";
  return /\.xml$/i.test(n) ? "XML" : "NFA";
}
function _numeroNoNome(nome){
  var m=/\.(\d{4,})\.(pdf|xml)$/i.exec(s(nome)) || /^NFA-(\d{4,})/i.exec(s(nome));
  return m ? m[1] : "";
}
function _nomeArquivoNFA(dataTransporte,produto,numero){
  var m=/^(\d{2})\/(\d{2})\/(\d{4})/.exec(s(dataTransporte)) ||
        /^(\d{2})-(\d{2})-(\d{4})/.exec(s(dataTransporte));
  var data=m ? (m[3]+"."+m[2]+"."+m[1])
             : Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"yyyy.MM.dd");
  return data+"."+(_pedacoNomeNFA(produto,18)||"PRODUTO")+"."+
         (_pedacoNomeNFA(numero,24)||"SEM-NUMERO");
}

/* Data, contrato e placa de um ticket — é o que nomeia a pasta da pesagem. */
function _dadosPesagemDoTicket(ticket_id){
  var vazio={data:"",contrato:"",placa:""};
  try{
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh||sh.getLastRow()<2) return vazio;
    var rows=sh.getRange(2,1,sh.getLastRow()-1,5).getValues();
    for(var i=0;i<rows.length;i++)
      if(s(rows[i][0])===s(ticket_id))
        return{data:fmtD(rows[i][1]),contrato:s(rows[i][3]),placa:s(rows[i][4])};
    return vazio;
  }catch(e){ return vazio; }
}

/* Põe na pasta da pesagem a NFA que já está no arquivo fiscal.
   Usa makeCopy: a cópia é feita dentro do Drive, sem baixar nem reenviar o PDF
   (importa: o Apps Script tem 6 minutos por execução). Repetir não duplica —
   se já houver NFA-<nº>.pdf na pasta, não faz nada. */
/* Arquivos desta nota na pasta, de UM tipo só.
   O tipo não é detalhe: a mesma nota tem PDF e XML com o mesmo nome, mudando
   só a extensão. Sem separar, regravar o PDF mandaria o XML para a lixeira
   junto — e procurar "a nota" acharia o XML e deixaria de gravar o PDF. */
function _arquivosDaNotaNaPasta(pasta,numero,ext){
  var n=s(numero), e=s(ext).toLowerCase(), achados=[];
  if(!n||!pasta) return achados;
  var it=pasta.getFiles();
  while(it.hasNext()){
    var f=it.next(), nm=f.getName(), low=nm.toLowerCase();
    if(nm.indexOf(n)<0) continue;
    if(e && low.lastIndexOf(e)!==low.length-e.length) continue;
    achados.push(f);
  }
  return achados;
}
/* Manda para a lixeira o que já estava ali para esta mesma nota, daquele tipo.
   Lixeira, não apagar de vez: se alguém regravar por engano, o arquivo volta. */
function _aposentarNotaDaPasta(pasta,numero,ext){
  var achados=_arquivosDaNotaNaPasta(pasta,numero,ext||".pdf");
  for(var i=0;i<achados.length;i++){
    try{ achados[i].setTrashed(true); }
    catch(e){ Logger.log("aposentar arquivo antigo da nota: "+e.message); }
  }
  return achados.length;
}
function _temNotaNaPasta(pasta,numero){
  return _arquivosDaNotaNaPasta(pasta,numero,".pdf").length>0;
}
function _copiarNFAparaPesagem(driveUrl,contrato,data,placa,numero,produto){
  var m=/\/d\/([a-zA-Z0-9_-]{10,})/.exec(s(driveUrl)) ||
        /[?&]id=([a-zA-Z0-9_-]{10,})/.exec(s(driveUrl));
  if(!m) return{ok:false,erro:"sem link do PDF no Drive"};
  var pasta=_pastaDaPesagem(contrato,data,placa,true);
  if(!pasta) return{ok:false,erro:"pesagem sem data — não dá para achar a pasta"};
  var nome=_nomeArquivoNFA(data,produto,numero)+".pdf";
  /* "Já está aqui?" se pergunta pelo NÚMERO, não pelo nome: as notas gravadas
     antes se chamam NFA-<nº>.pdf, e procurar pelo nome novo faria uma segunda
     cópia de cada uma delas. */
  if(_temNotaNaPasta(pasta,numero))
    return{ok:true,ja_existia:true,pasta:pasta.getUrl()};
  var copia=DriveApp.getFileById(m[1]).makeCopy(nome,pasta);
  try{ copia.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW); }catch(e){}
  return{ok:true,url:copia.getUrl(),pasta:pasta.getUrl()};
}

/* Arquiva na pasta da pesagem TODAS as NFAs já emitidas (aba NFAs_Emitidas).
   Serve para as notas de antes desta rotina e para as que falharam na hora da
   emissão. Vai em blocos, como a recuperação de assinaturas. */
function arquivarNFAsNasPesagens(inicio,limite){
  try{
    inicio=Math.max(0,parseInt(inicio,10)||0);
    limite=Math.min(60,Math.max(5,parseInt(limite,10)||25));
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName("NFAs_Emitidas");
    if(!aba||aba.getLastRow()<2)
      return{ok:true,total:0,vistas:0,copiadas:0,ja_tinham:0,sem_pdf:0,restantes:0,proxima:0,falhas:[]};
    var notas=aba.getRange(2,1,aba.getLastRow()-1,Math.max(8,aba.getLastColumn())).getValues();

    // Ticket → data e placa da pesagem (o nome da pasta sai daí)
    var shP=ss.getSheetByName("Pesagem"), mapa={};
    if(shP&&shP.getLastRow()>1){
      var pes=shP.getRange(2,1,shP.getLastRow()-1,5).getValues();
      for(var i=0;i<pes.length;i++)
        mapa[s(pes[i][0])]={data:fmtD(pes[i][1]),contrato:s(pes[i][3]),placa:s(pes[i][4])};
    }
    // Contrato → produto (entra no nome do arquivo: AAAA.MM.DD.PRODUTO.NUMERO)
    var shC=ss.getSheetByName(ABA_CONTRATOS), prods={};
    if(shC&&shC.getLastRow()>1){
      // nunca pedir mais colunas do que a aba tem — getRange estoura
      var nCols=Math.min(Math.max(COL.PRODUTO,shC.getLastColumn()),shC.getMaxColumns());
      var ctr=shC.getRange(2,1,shC.getLastRow()-1,nCols).getValues();
      for(var c=0;c<ctr.length;c++)
        prods[s(ctr[c][COL.ID-1])]=s(ctr[c][COL.GRUPO-1])||s(ctr[c][COL.PRODUTO-1]);
    }

    var fim=Math.min(notas.length,inicio+limite);
    var copiadas=0,jaTinham=0,semPdf=0,falhas=[];
    for(var k=inicio;k<fim;k++){
      var numero=s(notas[k][0]), ticket=s(notas[k][1]);
      var contrato=s(notas[k][2]), url=s(notas[k][7]);
      if(!ticket) continue;
      if(!url){ semPdf++; continue; }               // nota lançada à mão: não há PDF
      var t=mapa[ticket];
      if(!t){ falhas.push(numero+": ticket "+ticket+" não está na aba Pesagem"); continue; }
      try{
        var r=_copiarNFAparaPesagem(url,contrato||t.contrato,t.data,t.placa,numero,
          prods[contrato]||prods[t.contrato]||"");
        if(!r.ok) falhas.push(numero+": "+r.erro);
        else if(r.ja_existia) jaTinham++;
        else copiadas++;
      }catch(e){ falhas.push(numero+": "+e.message); }
    }
    return{ok:true,total:notas.length,vistas:fim,copiadas:copiadas,ja_tinham:jaTinham,
      sem_pdf:semPdf,falhas:falhas.slice(0,6),restantes:notas.length-fim,proxima:fim};
  }catch(e){ return{ok:false,erro:e.message}; }
}

/* Envia NFA + ticket da pesagem por e-mail (anexos) e devolve os links do Drive
   para o Adm mandar por WhatsApp. Busca os arquivos na pasta da placa. */
function enviarDocsTicket(p){
  try{
    var contrato=s(p.contrato)||"SEM-CONTRATO";
    var placa=s(p.placa).replace(/[^A-Za-z0-9]/g,"")||"SEM-PLACA";
    var data=s(p.data).replace(/\//g,"-");
    var chave=(s(p.pesagem)||(data+"_"+placa)).replace(/[\/\\:*?"<>|]/g,"-");
    var raiz=DriveApp.getFolderById(DRIVE_ID);
    var pFotos=_pastaMaisAntiga(raiz,"Fotos");
    var pCtr=pFotos?_pastaMaisAntiga(pFotos,contrato):null;
    var pasta=pCtr?_pastaMaisAntiga(pCtr,chave):null;
    if(!pasta) return{ok:false,erro:"Pasta da pesagem não encontrada: "+contrato+"/"+chave};

    /* nfa/ticket (um só) ficam por compatibilidade; a verdade está em 'lista':
       um ticket com duas notas tem dois PDFs e dois XMLs, e todos vão. */
    var anexos=[], links={pasta:pasta.getUrl(),nfa:"",ticket:"",lista:[]};
    var it=pasta.getFiles();
    while(it.hasNext()){
      var f=it.next(), nm=f.getName(), tipo=_tipoDoc(nm);
      if(!tipo) continue;
      if(tipo==="NFA") links.nfa=f.getUrl();
      if(tipo==="TICKET") links.ticket=f.getUrl();
      links.lista.push({tipo:tipo,nome:nm,numero:_numeroNoNome(nm),url:f.getUrl()});
      anexos.push(f.getBlob());
    }
    if(!anexos.length) return{ok:false,erro:"Nenhum NFA/TICKET nesta pasta ainda"};

    var enviado=false;
    var para=s(p.email);
    if(para){
      var html="<div style='font-family:Arial,sans-serif;max-width:600px'>"+
        "<div style='background:#1a3a6c;padding:18px;border-radius:8px 8px 0 0'>"+
        "<h2 style='color:#fff;margin:0'>📄 Documentos da carga</h2>"+
        "<p style='color:#aac4e8;margin:4px 0 0'>Placa "+s(p.placa)+" · Contrato "+contrato+"</p></div>"+
        "<div style='background:#fff;padding:20px;border:1px solid #ddd;border-top:none'>"+
        "<p>Seguem em anexo a <b>Nota Fiscal Avulsa</b> e o <b>ticket de pesagem</b>.</p>"+
        (s(p.motorista)?"<p>Motorista: <b>"+s(p.motorista)+"</b></p>":"")+
        (links.nfa?"<p>📄 <a href='"+links.nfa+"'>Abrir NFA no Drive</a></p>":"")+
        (links.ticket?"<p>🎫 <a href='"+links.ticket+"'>Abrir ticket no Drive</a></p>":"")+
        "<p style='color:#888;font-size:12px;margin-top:18px'>Fazenda Água Viva — enviado pelo sistema de pesagem</p>"+
        "</div></div>";
      // GmailApp (e não MailApp): o resto do script já usa Gmail. MailApp pede
      // um escopo de permissão A MAIS, e escopo novo faz o Apps Script recusar
      // TODO o script até ser autorizado de novo — inclusive o ping.
      GmailApp.sendEmail(para,"NFA + Ticket — Placa "+s(p.placa)+" — Contrato "+contrato,"",
        {htmlBody:html,attachments:anexos,name:"FAV — Fazenda Água Viva"});
      enviado=true;
    }
    return{ok:true,enviado_email:enviado,links:links,arquivos:anexos.length,
      wa_escritorio:s(FAV_WA_ESCRITORIO)};
  }catch(e){ return{ok:false,erro:e.message}; }
}

/* ── XML da nota ────────────────────────────────────────────────
   O XML é o documento fiscal de verdade; o PDF é só a representação dele. Vai
   para a MESMA pasta da pesagem e com o MESMO nome do PDF, mudando só a
   extensão: 2026.10.23.SOJA.28512778.pdf e .xml, lado a lado.
   O link fica na coluna 11 da aba NFAs_Emitidas, para o ticket mostrar em
   qualquer aparelho. Reanexar troca o anterior (o velho vai para a lixeira). */
function arquivarXMLnfa(d){
  try{
    d=d||{};
    var numero=s(d.numero_nfa);
    if(!numero) return{ok:false,erro:"Sem o número da nota — não dá para nomear o arquivo"};
    var b64=s(d.base64);
    if(!b64) return{ok:false,erro:"Sem o arquivo"};

    /* Em lote, o robô tem só o número da nota — nem ticket, nem placa, nem
       data. A aba NFAs_Emitidas liga número → ticket, e o ticket dá o resto.
       Com isso dá para arquivar o XML de qualquer nota já registrada. */
    var ticket=s(d.ticket_id)||_ticketDaNota(numero);
    var t=_dadosPesagemDoTicket(ticket);
    var contrato=s(d.contrato)||t.contrato;
    var data=s(d.data)||t.data;
    var placa=s(d.placa)||t.placa;
    if(!data) return{ok:false,erro:"Não achei a pesagem da nota "+numero+" — registre a nota no app primeiro"};
    var pasta=_pastaDaPesagem(contrato,data,placa,true);
    if(!pasta) return{ok:false,erro:"Pesagem sem data — não achei a pasta"};

    var nome=_nomeArquivoNFA(data,s(d.produto)||_produtoDoContrato(contrato),numero)+".xml";
    _aposentarNotaDaPasta(pasta,numero,".xml");          // só o XML; o PDF fica
    var blob=Utilities.newBlob(Utilities.base64Decode(b64),"text/xml",nome);
    var arq=pasta.createFile(blob);
    try{ arq.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW); }catch(e){}

    var gravou=_gravarXMLnaPlanilha(ticket,numero,arq.getUrl());
    return{ok:true,url:arq.getUrl(),nome:nome,pasta:pasta.getUrl(),na_planilha:gravou,
      ticket:ticket,placa:placa};
  }catch(e){ return{ok:false,erro:e.message}; }
}
/* Qual ticket é a nota de número X (aba NFAs_Emitidas). */
function _ticketDaNota(numero){
  try{
    var n=s(numero); if(!n) return "";
    var aba=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("NFAs_Emitidas");
    if(!aba||aba.getLastRow()<2) return "";
    var rows=aba.getRange(2,1,aba.getLastRow()-1,3).getValues();   // Nº, Ticket, Contrato
    for(var i=0;i<rows.length;i++) if(s(rows[i][0])===n) return s(rows[i][1]);
    return "";
  }catch(e){ return ""; }
}
function _produtoDoContrato(id){
  try{
    if(!s(id)) return "";
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName(ABA_CONTRATOS);
    if(!sh||sh.getLastRow()<2) return "";
    var nc=Math.min(Math.max(COL.PRODUTO,sh.getLastColumn()),sh.getMaxColumns());
    var rows=sh.getRange(2,1,sh.getLastRow()-1,nc).getValues();
    for(var i=0;i<rows.length;i++)
      if(s(rows[i][COL.ID-1])===s(id))
        return s(rows[i][COL.GRUPO-1])||s(rows[i][COL.PRODUTO-1]);
    return "";
  }catch(e){ return ""; }
}
/* Coluna 11 da aba NFAs_Emitidas: link do XML. Cria o cabeçalho se faltar. */
function _gravarXMLnaPlanilha(ticket,numero,url){
  try{
    var aba=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("NFAs_Emitidas");
    if(!aba||aba.getLastRow()<2) return false;
    if(aba.getMaxColumns()<11) aba.insertColumnsAfter(aba.getMaxColumns(),11-aba.getMaxColumns());
    if(!s(aba.getRange(1,11).getValue()))
      aba.getRange(1,11).setValue("XML URL").setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
    var rows=aba.getRange(2,1,aba.getLastRow()-1,2).getValues();   // Nº e Ticket
    var linha=-1;
    for(var i=0;i<rows.length;i++){
      if(s(rows[i][0])===s(numero)){ linha=i; break; }              // pelo número: é a nota
      if(linha<0 && s(ticket) && s(rows[i][1])===s(ticket)) linha=i; // reserva: a linha do ticket
    }
    if(linha<0) return false;   // nota ainda não registrada; o XML foi para o Drive assim mesmo
    aba.getRange(linha+2,11).setValue(url);
    return true;
  }catch(e){ Logger.log("gravar link do XML: "+e.message); return false; }
}

/* Devolve o NFA e o ticket da pasta da pesagem em base64.
   É o que permite mandar os PDFs ANEXADOS na conversa do WhatsApp: o link
   wa.me só carrega texto, nunca arquivo. Com os bytes na mão, o app monta os
   arquivos e entrega ao compartilhamento do aparelho, que põe os anexos na
   conversa. */
function baixarDocsTicket(p){
  try{
    var contrato=s(p.contrato)||"SEM-CONTRATO";
    var placa=s(p.placa).replace(/[^A-Za-z0-9]/g,"")||"SEM-PLACA";
    var data=s(p.data).replace(/\//g,"-");
    var pasta=_pastaDaPesagem(contrato,data,placa,false);
    if(!pasta) return{ok:false,erro:"Pasta da pesagem não encontrada: "+contrato+"/"+data+"_"+placa};

    var arqs=[], it=pasta.getFiles(), bytesTotal=0;
    while(it.hasNext()){
      var f=it.next(), nm=f.getName();
      var tipoDoc=_tipoDoc(nm);
      if(!tipoDoc) continue;                       // NFA (PDF), XML e TICKET — nada mais
      var b=f.getBlob(), by=b.getBytes();
      // Teto de segurança: a resposta do Apps Script é um texto só, e base64
      // engorda ~33%. Passando disso, melhor mandar o link do que estourar.
      if(bytesTotal+by.length > 18*1024*1024) continue;
      bytesTotal+=by.length;
      arqs.push({nome:_nomeDocEnvio(nm,placa,data),tipo:tipoDoc,
        mime:b.getContentType()||(tipoDoc==="XML"?"text/xml":"application/pdf"),
        base64:Utilities.base64Encode(by),
        url:f.getUrl()});
    }
    if(!arqs.length) return{ok:false,erro:"Nenhum NFA/TICKET nesta pasta ainda"};
    return{ok:true,arquivos:arqs,pasta:pasta.getUrl(),wa_escritorio:s(FAV_WA_ESCRITORIO)};
  }catch(e){ return{ok:false,erro:e.message}; }
}
/* Na pasta, o ticket se chama só TICKET.pdf — na conversa, todos chegariam com
   o mesmo nome. A nota já vai nomeada (2026.10.23.SOJA.28512778.pdf), e nessa
   não se mexe: ela já diz data, produto e número. */
/* Nome do arquivo NA CONVERSA: a placa na frente de todos.
   No WhatsApp cada anexo vira uma bolha, o texto fica só na primeira e a
   ordem é a que o aparelho quiser. O que amarra os cinco ao mesmo ticket é o
   nome que aparece em cada bolha — por isso todos começam pela placa:
     PLF1D04-TICKET-13-11-2026.pdf
     PLF1D04-NFA-28622570.pdf · PLF1D04-XML-28622570.xml
     PLF1D04-NFA-28622579.pdf · PLF1D04-XML-28622579.xml
   Na pasta do Drive os nomes continuam os de sempre; isto é só a cópia enviada. */
function _nomeDocEnvio(nome,placa,data){
  var tipo=_tipoDoc(nome), ext=(nome.match(/\.[A-Za-z0-9]+$/)||[".pdf"])[0];
  var pl=s(placa)||"SEM-PLACA";
  if(tipo==="TICKET") return (pl+"-TICKET"+(data?"-"+data:"")+ext).replace(/[\/\\:*?"<>|]/g,"-");
  if(tipo==="NFA"||tipo==="XML"){
    var num=_numeroNoNome(nome);
    return pl+"-"+tipo+(num?"-"+num:"")+ext;
  }
  var base=nome.replace(/\.[A-Za-z0-9]+$/,"");
  return (pl+"-"+base+(data?"-"+data:"")+ext).replace(/[\/\\:*?"<>|]/g,"-");
}

// numeroInformado: o número já resolvido por quem chamou (lido na tela da
// SEFAZ pela extensão ou extraído do PDF). Chegar aqui sem número é erro de
// programação — não se inventa número de nota fiscal.
function salvarPDFnfa(pdf_base64,emitente,dest_nome,numeroInformado,dataTransporte,produto){
  if(!s(numeroInformado)) throw new Error("salvarPDFnfa sem número da nota");
  var agr=new Date();
  var ano=String(agr.getFullYear());
  var meses=["JANEIRO","FEVEREIRO","MARÇO","ABRIL","MAIO","JUNHO","JULHO","AGOSTO","SETEMBRO","OUTUBRO","NOVEMBRO","DEZEMBRO"];
  var mes=String(agr.getMonth()+1).padStart(2,"0")+"-"+meses[agr.getMonth()];
  var raiz=DriveApp.getFolderById(DRIVE_PASTA_NFA);
  var pEm=obterOuCriar(raiz,emitente.toUpperCase());
  var pAno=obterOuCriar(pEm,ano);
  var pMes=obterOuCriar(pAno,mes);
  var numero_nfa=s(numeroInformado);
  // Mesmo nome do Downloads e da pasta da pesagem: AAAA.MM.DD.PRODUTO.NUMERO.
  // A pasta já diz o emitente, o ano e o mês; o destinatário no nome só
  // alongava o arquivo e deixava os três lugares diferentes entre si.
  var nome=_nomeArquivoNFA(dataTransporte,produto,numero_nfa)+".pdf";
  var blob=Utilities.newBlob(Utilities.base64Decode(pdf_base64),"application/pdf",nome);
  var arq=pMes.createFile(blob);
  arq.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW);
  return{url:arq.getUrl(),numero_nfa:numero_nfa,nome:nome};
}

/* Pasta única, à prova de chamadas simultâneas.
   "procurar e, se não achar, criar" duplicava pastas: fotos e ticket sobem ao
   mesmo tempo (e vários caminhões do mesmo contrato em seguida), então duas
   execuções não achavam a pasta e ambas criavam — o Drive aceita homônimas.
   Agora a criação é serializada por LockService e, havendo homônimas antigas,
   usa-se sempre a MAIS ANTIGA, para os arquivos pararem de se espalhar. */
function _pastaMaisAntiga(parent,nome){
  var it=parent.getFoldersByName(nome), esc=null;
  while(it.hasNext()){
    var f=it.next();
    if(!esc || f.getDateCreated()<esc.getDateCreated()) esc=f;
  }
  return esc;
}
function obterOuCriar(parent,nome){
  var achada=_pastaMaisAntiga(parent,nome);
  if(achada) return achada;
  var lock=LockService.getScriptLock();
  try{ lock.waitLock(20000); }catch(e){}
  try{
    achada=_pastaMaisAntiga(parent,nome);      // outra execução pode ter criado
    return achada || parent.createFolder(nome);
  } finally { try{ lock.releaseLock(); }catch(e){} }
}

/* ── Consolidar pastas duplicadas do Drive ──────────────────────
   Junta pastas de mesmo nome (herança do bug de criação simultânea):
   move o conteúdo para a mais antiga e manda as vazias para a lixeira.
   Roda em Fotos/Recepcao e na raiz das NFAs. */
function _moverConteudoPasta(de,para){
  var fi=de.getFiles();
  while(fi.hasNext()){
    var f=fi.next();
    try{
      if(para.getFilesByName(f.getName()).hasNext())
        f.setName(f.getName().replace(/(\.[^.]+)?$/, "-dup$1"));
      f.moveTo(para);
    }catch(e){ Logger.log("mover arquivo: "+e.message); }
  }
  var fo=de.getFolders();
  while(fo.hasNext()){ var sf=fo.next(); try{ sf.moveTo(para); }catch(e){ Logger.log("mover pasta: "+e.message); } }
}
function _mesclarHomonimas(pai,nivel,cont){
  if(nivel>3) return;
  var porNome={}, it=pai.getFolders();
  while(it.hasNext()){
    var f=it.next(), nm=f.getName();
    if(!porNome[nm]) porNome[nm]=[];
    porNome[nm].push(f);
  }
  Object.keys(porNome).forEach(function(nm){
    var lista=porNome[nm];
    if(lista.length>1){
      lista.sort(function(a,b){ return a.getDateCreated()-b.getDateCreated(); });
      var alvo=lista[0];
      for(var i=1;i<lista.length;i++){
        _moverConteudoPasta(lista[i],alvo);
        lista[i].setTrashed(true);
        cont.mescladas++;
      }
      porNome[nm]=[alvo];
    }
  });
  Object.keys(porNome).forEach(function(nm){ _mesclarHomonimas(porNome[nm][0],nivel+1,cont); });
}
function consolidarPastasDrive(){
  var lock=LockService.getScriptLock();
  try{ lock.waitLock(30000); }catch(e){}
  try{
    var cont={mescladas:0};
    _mesclarHomonimas(DriveApp.getFolderById(DRIVE_ID),0,cont);
    if(DRIVE_PASTA_NFA && DRIVE_PASTA_NFA!==DRIVE_ID)
      _mesclarHomonimas(DriveApp.getFolderById(DRIVE_PASTA_NFA),0,cont);
    return{ok:true,pastas:cont.mescladas};
  }catch(e){ return{ok:false,erro:e.message}; }
  finally{ try{ lock.releaseLock(); }catch(e){} }
}

/* O número saía SEMPRE como "T" + relógio (T855748, T956080...), nunca o
   número de verdade da nota. O motivo: base64Decode devolve um vetor de
   BYTES, e .toString() nele dá "37,80,68,70,..." — a busca pelo "Nº" jamais
   encontrava nada e caía no provisório. Agora os bytes viram texto de
   verdade. Mesmo assim o PDF pode estar comprimido e não revelar o número;
   por isso o melhor caminho é a extensão mandar o número lido na tela da
   SEFAZ (payload.numero_nfa), e este aqui é só o plano B. */
function extrairNumeroNFA(b64){
  try{
    var bruto=Utilities.newBlob(Utilities.base64Decode(b64)).getDataAsString("ISO-8859-1");
    /* PDF gravado em UTF-8 e lido como ISO-8859-1 vira "NÂº 28511146" e
       "NÃºmero" — e aí nenhum padrão com º casava. Desfazer os pares
       0xC2/0xC3 devolve o texto ao que ele deveria ser. */
    var txt=bruto.replace(/Â([ -¿])/g,"$1")
                 .replace(/Ã([\u0080-¿])/g,function(_,c){ return String.fromCharCode(c.charCodeAt(0)+64); });
    // [ºo°.]{1,2} cobre "Nº", "N.", "No" e "No." de uma vez
    var m=txt.match(/N[ºo°\.]{1,2}\s*[:\-]?\s*(\d{6,9})/i)
        || txt.match(/Nota\s+Fiscal.*?n[ºo°\.]{1,2}\s*[:\-]?\s*(\d{6,9})/i)
        || txt.match(/\bNFA\s*n?[ºo°\.]{0,2}\s*[:\-]?\s*(\d{6,9})/i)
        // "Número da Nota: 28511146" — exige a palavra Número, para não pescar
        // inscrição estadual, CEP ou qualquer número solto do documento
        || txt.match(/N[úu]mero\s*(?:d[ao]\s*Nota\s*)?[:\-]?\s*(\d{6,9})/i);
    return m?m[1]:null;
  }catch(e){return null;}
}

function enviarEmailNFA(para,dest_nome,emit_nome,numero_nfa,drive_url,pdf_base64,nome_arquivo,produtos){
  var data=Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd/MM/yyyy");
  var linhas=produtos.map(function(p){
    var t=n(p.quantidade)*n(p.valor_unitario);
    return "<tr><td style='padding:6px 10px;border-bottom:1px solid #eee'>"+s(p.produto)+"</td>"+
      "<td style='padding:6px 10px;border-bottom:1px solid #eee;text-align:right'>"+Number(p.quantidade).toLocaleString("pt-BR")+" "+(p.unidade||"kg")+"</td>"+
      "<td style='padding:6px 10px;border-bottom:1px solid #eee;text-align:right'>R$ "+Number(p.valor_unitario).toFixed(4)+"</td>"+
      "<td style='padding:6px 10px;border-bottom:1px solid #eee;text-align:right'>R$ "+t.toLocaleString("pt-BR",{minimumFractionDigits:2})+"</td></tr>";
  }).join("");
  var html="<div style='font-family:Arial,sans-serif;max-width:600px;margin:0 auto'>"+
    "<div style='background:#1a3a6c;padding:20px;border-radius:8px 8px 0 0'>"+
    "<h2 style='color:white;margin:0'>📄 Nota Fiscal Avulsa</h2>"+
    "<p style='color:#aac4e8;margin:4px 0 0'>NFA Nº "+numero_nfa+" — "+data+"</p></div>"+
    "<div style='background:white;padding:24px;border:1px solid #ddd;border-top:none'>"+
    "<p>Prezado(a) <strong>"+dest_nome+"</strong>,</p>"+
    "<p>Segue a Nota Fiscal Avulsa emitida por <strong>"+emit_nome+"</strong>.</p>"+
    "<table style='width:100%;border-collapse:collapse;margin:16px 0;font-size:13px'>"+
    "<thead><tr style='background:#f5f5f5'>"+
    "<th style='padding:8px 10px;text-align:left;border-bottom:2px solid #ddd'>Produto</th>"+
    "<th style='padding:8px 10px;text-align:right;border-bottom:2px solid #ddd'>Qtd</th>"+
    "<th style='padding:8px 10px;text-align:right;border-bottom:2px solid #ddd'>Vlr. Unit.</th>"+
    "<th style='padding:8px 10px;text-align:right;border-bottom:2px solid #ddd'>Total</th></tr></thead>"+
    "<tbody>"+linhas+"</tbody></table>"+
    "<p><a href='"+drive_url+"' style='background:#1a3a6c;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;font-size:13px'>📥 Ver PDF no Drive</a></p>"+
    "<p style='color:#888;font-size:11px;margin-top:24px'>PDF também em anexo.<br>Fazenda Água Viva — FAV Sistema v2</p>"+
    "</div></div>";
  var pdfBlob=Utilities.newBlob(Utilities.base64Decode(pdf_base64),"application/pdf",nome_arquivo);
  GmailApp.sendEmail(para,"NFA Nº "+numero_nfa+" — "+emit_nome,"",{htmlBody:html,attachments:[pdfBlob],name:"FAV — Fazenda Água Viva"});
}

function montarMsgWA(dest_nome,emit_nome,numero_nfa,drive_url,produtos){
  var data=Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd/MM/yyyy");
  var total=0;
  var linhas=produtos.map(function(p){
    var t=n(p.quantidade)*n(p.valor_unitario);total+=t;
    return "▪ "+s(p.produto)+": "+Number(p.quantidade).toLocaleString("pt-BR")+" "+(p.unidade||"kg")+" × R$ "+Number(p.valor_unitario).toFixed(4);
  }).join("\n");
  return "📄 *Nota Fiscal Avulsa — FAV*\n\nOlá *"+dest_nome+"*,\n\nSegue NFA emitida por *"+emit_nome+"*:\n\n"+
    "*NFA Nº:* "+numero_nfa+"\n*Data:* "+data+"\n\n*Produtos:*\n"+linhas+"\n\n"+
    "*Total:* R$ "+total.toLocaleString("pt-BR",{minimumFractionDigits:2})+"\n\n"+
    "📎 PDF: "+drive_url+"\n\n_Fazenda Água Viva — FAV Sistema v2_";
}

function montarLinkWA(numero,mensagem){
  return"https://wa.me/"+numero.replace(/\D/g,"")+"?text="+encodeURIComponent(mensagem);
}

function registrarNFAEmitida(ticket_id,contrato_id,emitente,dest_nome,numero_nfa,drive_url,sacas,peso_kg){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName("NFAs_Emitidas");
    if(!aba){
      aba=ss.insertSheet("NFAs_Emitidas");
      var cab=["Nº NFA","Ticket","Contrato","Emitente","Destinatário","Sacas","Data Emissão","Drive URL","Registrado Em","Peso kg","XML URL"];
      aba.getRange(1,1,1,cab.length).setValues([cab]).setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
      aba.setFrozenRows(1);
    }
    // Coluna 10 = Peso kg exato desta NFA (o app usa p/ saber o que falta emitir).
    // Planilhas antigas têm só 9 colunas — cria a coluna/cabeçalho se faltar.
    if(aba.getMaxColumns()<10) aba.insertColumnsAfter(aba.getMaxColumns(),10-aba.getMaxColumns());
    if(!s(aba.getRange(1,10).getValue()))
      aba.getRange(1,10).setValue("Peso kg").setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
    /* Registrar duas vezes a MESMA nota somava tudo em dobro: o app soma as
       sacas de todas as NFAs do ticket para saber o que falta emitir. Acontecia
       ao anexar o PDF de novo "por via das dúvidas" — e aconteceu: um ticket
       ficou com três linhas. Agora, se já existe linha do mesmo ticket com o
       mesmo número, ou com número provisório (T...), a linha é ATUALIZADA. */
    var linha=[numero_nfa,ticket_id,contrato_id,emitente,dest_nome,sacas,
      Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd/MM/yyyy"),drive_url,agora(),Math.round(n(peso_kg))];
    var ultima=aba.getLastRow();
    if(ultima>1){
      var atuais=aba.getRange(2,1,ultima-1,2).getValues();   // Nº e Ticket
      var novoProvisorio=/^T\d+$/i.test(s(numero_nfa));
      for(var i=0;i<atuais.length;i++){
        if(s(atuais[i][1])!==s(ticket_id)) continue;
        var numAtual=s(atuais[i][0]);
        var mesmoNumero=numAtual===s(numero_nfa);
        var eraProvisorio=/^T\d+$/i.test(numAtual);
        // nota nova de verdade sobre um registro provisório: troca.
        if(mesmoNumero || (eraProvisorio && !novoProvisorio)){
          aba.getRange(i+2,1,1,linha.length).setValues([linha]);
          return;
        }
      }
    }
    aba.appendRow(linha);
  }catch(e){Logger.log("registrarNFAEmitida: "+e.message);}
}

/* Nota fiscal lançada à mão pelo Adm (emitida fora do robô). Grava na mesma
   aba NFAs_Emitidas, então o ticket passa a contar como "com NF" em qualquer
   aparelho, igual às notas do robô. Regravar o mesmo ticket ATUALIZA a linha
   em vez de duplicar. */
function registrarNFmanual(p){
  try{
    var ticket=s(p.ticket_id), numero=s(p.numero);
    if(!ticket) return{ok:false,erro:"Ticket não informado"};
    if(!numero) return{ok:false,erro:"Nº da nota não informado"};
    var kg=n(p.peso_kg), sacas=Math.round(kg/60);
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName("NFAs_Emitidas");
    if(!aba){
      aba=ss.insertSheet("NFAs_Emitidas");
      var cab=["Nº NFA","Ticket","Contrato","Emitente","Destinatário","Sacas","Data Emissão","Drive URL","Registrado Em","Peso kg","XML URL"];
      aba.getRange(1,1,1,cab.length).setValues([cab]).setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
      aba.setFrozenRows(1);
    }
    if(aba.getMaxColumns()<10) aba.insertColumnsAfter(aba.getMaxColumns(),10-aba.getMaxColumns());
    var hoje=Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"dd/MM/yyyy");
    var linha=[numero,ticket,s(p.contrato),"MANUAL",s(p.motorista),sacas,hoje,"",agora()+" · "+s(p.por),Math.round(kg)];
    // Já existe linha manual deste ticket? Atualiza, para o Adm poder corrigir.
    if(aba.getLastRow()>1){
      var rows=aba.getRange(2,1,aba.getLastRow()-1,4).getValues();
      for(var i=0;i<rows.length;i++){
        if(s(rows[i][1])===ticket && s(rows[i][3])==="MANUAL"){
          aba.getRange(i+2,1,1,linha.length).setValues([linha]);
          return{ok:true,ticket:ticket,numero:numero,atualizado:true};
        }
      }
    }
    aba.appendRow(linha);
    return{ok:true,ticket:ticket,numero:numero,atualizado:false};
  }catch(e){ return{ok:false,erro:e.message}; }
}

function criarAbaContratos(ss){
  var aba=ss.getSheetByName(ABA_CONTRATOS);
  if(aba) return aba;
  aba=ss.insertSheet(ABA_CONTRATOS);
  var cab=["ID","Emitente","Tipo_Nota","Dest_IE","Dest_CNPJ","Dest_Nome","Dest_Email","Dest_WA",
    "Grupo","Tipo_Operacao","Produto","Unidade","Valor_Unit","Vol_Total","Vol_Entregue","Saldo",
    "Safra","Origem","Resp_Frete","Info_Comp","Balanca",
    "WA_Classificador","WA_Comprador","Email_Classificador","Email_Comprador",
    "Status","Criado_Em","Obs","Dispositivo_Legal"];
  aba.getRange(1,1,1,cab.length).setValues([cab]).setBackground("#1a3a6c").setFontColor("white").setFontWeight("bold");
  aba.setFrozenRows(1);
  aba.autoResizeColumns(1,cab.length);
  return aba;
}
function criarAbaContratosNFA(ss){return criarAbaContratos(ss);}

// ── Listagem única (todos os contratos) ──
function listarContratosUnico(filtros){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName(ABA_CONTRATOS);
    if(!aba) aba=criarAbaContratos(ss);
    if(aba.getLastRow()<=1) return{ok:true,contratos:[]};
    var dados=aba.getDataRange().getValues();
    var lista=[];
    for(var i=1;i<dados.length;i++){
      var r=dados[i];if(!s(r[COL.ID-1]))continue;
      if(filtros&&filtros.status&&s(r[COL.STATUS-1])!==filtros.status)continue;
      if(filtros&&filtros.emitente&&s(r[COL.EMITENTE-1])!==filtros.emitente)continue;
      lista.push(linhaParaContrato(r,i+1));
    }
    return{ok:true,contratos:lista};
  }catch(e){return{ok:false,erro:e.message};}
}

// ── Salvamento único ──
function salvarContratoUnico(dados){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var aba=ss.getSheetByName(ABA_CONTRATOS);
    if(!aba) aba=criarAbaContratos(ss);
    var agr=new Date();
    if(dados.linha){
      var row=montarLinhaContrato(dados,n(dados.volume_entregue||0),s(dados.criado_em)||agora(),s(dados.status||"Ativo"));
      aba.getRange(dados.linha,1,1,NUM_COLS_CONTRATO).setValues([row]);
    }else{
      var id=dados.id||("CTR-"+agr.getFullYear()+"-"+String(aba.getLastRow()).padStart(4,"0"));
      dados.id=id;
      var row=montarLinhaContrato(dados,0,agora(),"Ativo");
      aba.appendRow(row);
    }
    return{ok:true,id:dados.id};
  }catch(e){return{ok:false,erro:e.message};}
}

// ══════════════════════════════════════════════════════════════
// EXPEDIÇÃO
// ══════════════════════════════════════════════════════════════
/* ══ GRAVAÇÃO SERIALIZADA ═══════════════════════════════════════
   O app grava a pesagem na fila ANTES de enviar e aceita, de propósito, mandar
   a mesma pesagem duas vezes (fila + sync de 3 min + sync em segundo plano do
   Android). A promessa era "inofensivo: o servidor atualiza a linha pelo id".
   Só que isso vale em sequência. Dois envios AO MESMO TEMPO rodam em
   execuções paralelas do Apps Script: as duas leem a coluna de ids, nenhuma
   acha o id, as duas fazem appendRow — e a planilha fica com a pesagem em
   dobro. O cadeado faz os envios entrarem um de cada vez, e aí a promessa
   passa a ser verdade. */
function _comLock(fn){
  var lock=LockService.getScriptLock();
  var pegou=false;
  try{ pegou=lock.tryLock(30000); }catch(e){}
  if(!pegou) return {ok:false,erro:"A planilha está ocupada com outro envio — tente de novo em instantes"};
  try{ return fn(); }
  finally{ try{ lock.releaseLock(); }catch(e){} }
}
function salvarPesagem(o){ return _comLock(function(){ return _salvarPesagemSemLock(o); }); }
function atualizarPesagem(o){ return _comLock(function(){ return _atualizarPesagemSemLock(o); }); }

function _salvarPesagemSemLock(o){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var sh=ss.getSheetByName("Pesagem");
  if(!sh){configurarPlanilha();sh=ss.getSheetByName("Pesagem");}
  if(sh.getLastRow()>1){
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){if(s(ids[i][0])===s(o.id))return _atualizarPesagemSemLock(o);}
  }
  var linha=[
    s(o.id),s(o.dataEntrada),s(o.horaEntrada),s(o.numOrdem),
    s(o.placa),s(o.motorista),s(o.cpf),
    n(o.eixosDianteiro||1),n(o.eixosSimples),n(o.eixosDuplos),n(o.eixosTriplos),
    n(o.totalEixos),s(o.formulaEixos),n(o.pbtMax||o.limPeso),
    n(o.tara),n(o.pesoBruto),n(o.cargaLiquida),
    s(o.status||"Aguardando"),s(o.funcionario),s(o.obs),
    s(o.dataHoraFim),_colAssinatura(o),
    s(o.municipio),s(o.estado),b(o.longo)?"Sim":"Nao",
    s(o.transpCnpj),s(o.transpNome)
  ];
  sh.appendRow(linha);
  var row=sh.getLastRow();
  var st=s(o.statusPeso).replace(/(Finalizado\s*[-—]\s*)+/gi,"").trim();if(!/CONFORME|ATEN|EXCEDIDO/i.test(st))st="";
  var cor=st==="EXCEDIDO"?"#fce8e8":st==="ATENCAO"?"#fff3cd":st!==""?"#e8f5e9":"#fff9e6";
  sh.getRange(row,1,1,linha.length).setBackground(cor);
  if(st!==""){sh.getRange(row,18).setValue("Finalizado - "+st).setFontWeight("bold").setFontColor(st==="EXCEDIDO"?"#c0392b":"#1a5c45");}
  /* Pesagem que CHEGA já finalizada (o aparelho estava sem rede na entrada e
     só mandou no fim) nunca passava pela atualização — o contrato e o estoque
     ficavam sem essa carga até alguém apertar Recalcular. */
  if(st!==""){ recalcularVolumeContratos(); _atualizarEstoque(); }
  return{ok:true,id:s(o.id),row:row};
}

/* Coluna Assinatura: a imagem em base64 não cabe na planilha, então ali vai o
   LINK do Drive quando existir — é o que permite o ticket aparecer assinado em
   outro aparelho — e "Sim"/"Nao" quando não há link. O app já aceita as duas
   coisas: se começar com http, mostra a imagem. */
function _colAssinatura(o,jaGravado){
  var u=s(o&&o.assinaturaUrl);
  if(u.indexOf("http")===0) return u;
  if(jaGravado && s(jaGravado).indexOf("http")===0) return jaGravado;
  return (o&&o.assinatura)?"Sim":"Nao";
}
/* O link que o Drive devolve (getUrl) é a PÁGINA do arquivo — dentro de uma
   <img> ela não carrega, aparece em branco. O endereço de miniatura carrega e
   serve para qualquer tamanho de tela. A conversão é na leitura, então vale
   também para os links já gravados. */
function _urlImagemDrive(u){
  u=s(u);
  if(u.indexOf("http")!==0) return u;                 // "Sim"/"Nao" passam direto
  if(u.indexOf("drive.google.com/thumbnail")>=0) return u;
  var m=/\/d\/([a-zA-Z0-9_-]{10,})/.exec(u) || /[?&]id=([a-zA-Z0-9_-]{10,})/.exec(u);
  return m ? "https://drive.google.com/thumbnail?id="+m[1]+"&sz=w1000" : u;
}
/* ══ RECUPERAR ASSINATURAS ANTIGAS ═══════════════════════════════
   Até o v183 o link da assinatura não era gravado na planilha, então as
   pesagens antigas abrem sem assinatura em qualquer aparelho que não seja o
   que colheu. A imagem, porém, está no Drive desde sempre: o arquivamento das
   fotos manda a assinatura junto, em
     <Drive>/Fotos/<contrato>/<data>_<PLACA>/ASSINATURA.jpg
   Esta rotina percorre a planilha, acha esse arquivo e grava o link na coluna
   22. Vai em blocos por causa do limite de 6 minutos do Apps Script: devolve
   quantas faltam e o app chama de novo até zerar. */
function _pastaPorNome(pai,nome){
  if(!pai||!nome) return null;
  var it=pai.getFoldersByName(nome);
  return it.hasNext()?it.next():null;
}
function _acharAssinaturaNoDrive(contrato,dataEntrada,placa,cache){
  var ref=s(contrato).replace(/[^a-zA-Z0-9.\-]/g,"")||"SEM-CONTRATO";
  var data=s(dataEntrada).replace(/\//g,"-");
  var pl=s(placa).replace(/[^a-zA-Z0-9]/g,"")||"SEM-PLACA";
  if(!data) return null;
  var chave=(data+"_"+pl).replace(/[\/\\:*?"<>|]/g,"-");
  var cacheKey=ref+"|"+chave;
  if(cache.pastas[cacheKey]===undefined){
    var raiz=cache.raiz||(cache.raiz=_pastaPorNome(DriveApp.getFolderById(DRIVE_ID),"Fotos"));
    if(!raiz){ cache.pastas[cacheKey]=null; }
    else{
      if(cache.contratos[ref]===undefined) cache.contratos[ref]=_pastaPorNome(raiz,ref);
      var subc=cache.contratos[ref];
      cache.pastas[cacheKey]=subc?_pastaPorNome(subc,chave):null;
    }
  }
  var ped=cache.pastas[cacheKey];
  if(!ped) return null;
  var arqs=ped.getFiles();
  while(arqs.hasNext()){
    var f=arqs.next();
    if(/^ASSINATURA/i.test(f.getName())){
      try{ f.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW); }catch(e){}
      return f.getUrl();
    }
  }
  return null;
}
function recuperarAssinaturas(inicio,limite){
  try{
    inicio=Math.max(0,parseInt(inicio,10)||0);
    limite=Math.min(150,Math.max(10,parseInt(limite,10)||80));
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh||sh.getLastRow()<2) return {ok:true,total:0,vistas:0,achadas:0,proxima:0,restantes:0};
    var total=sh.getLastRow()-1;
    var dados=sh.getRange(2,1,total,22).getValues();
    var cache={raiz:null,contratos:{},pastas:{}};
    var achadas=0, vistas=0, i;
    var fim=Math.min(total,inicio+limite);
    for(i=inicio;i<fim;i++){
      vistas++;
      var r=dados[i];
      if(!s(r[0])) continue;                       // linha sem id
      var atualCol=s(r[21]);
      if(atualCol.indexOf("http")===0) continue;   // já tem link
      if(s(r[17]).toLowerCase().indexOf("finaliz")<0) continue;  // só pesagem finalizada
      var url=_acharAssinaturaNoDrive(r[3],fmtD(r[1]),r[4],cache);
      if(url){ sh.getRange(i+2,22).setValue(url); achadas++; }
    }
    return {ok:true,total:total,vistas:vistas,achadas:achadas,
            proxima:fim,restantes:Math.max(0,total-fim)};
  }catch(e){ return {ok:false,erro:e.message}; }
}

/* Ordem de carregamento anexada pelo Adm no ticket, depois da pesagem. O
   arquivo vai para a mesma pasta da carga no Drive; aqui fica só o link, na
   coluna 31, para o ticket mostrar em qualquer aparelho. */
function registrarOrdemUrl(d){
  try{
    var id=s(d&&d.id), url=s(d&&d.url);
    if(!id || url.indexOf("http")!==0) return {ok:false,erro:"id ou url invalidos"};
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh || sh.getLastRow()<2) return {ok:false,erro:"Aba Pesagem vazia"};
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){
      if(s(ids[i][0])===id){ sh.getRange(i+2,31).setValue(url); return {ok:true}; }
    }
    return {ok:false,erro:"Pesagem nao encontrada: "+id};
  }catch(e){ return {ok:false,erro:e.message}; }
}
// Gravar só o link da assinatura, depois que a imagem subiu para o Drive
function registrarAssinaturaUrl(d){
  try{
    var id=s(d&&d.id), url=s(d&&d.url);
    if(!id || url.indexOf("http")!==0) return {ok:false,erro:"id ou url invalidos"};
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh || sh.getLastRow()<2) return {ok:false,erro:"Aba Pesagem vazia"};
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){
      if(s(ids[i][0])===id){ sh.getRange(i+2,22).setValue(url); return {ok:true}; }
    }
    return {ok:false,erro:"Pesagem nao encontrada: "+id};
  }catch(e){ return {ok:false,erro:e.message}; }
}

function _atualizarPesagemSemLock(o){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var sh=ss.getSheetByName("Pesagem");
  if(!sh||sh.getLastRow()<2)return _salvarPesagemSemLock(o);
  var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
  var idx=-1;
  for(var i=0;i<ids.length;i++){if(s(ids[i][0])===s(o.id)){idx=i;break;}}
  if(idx<0)return _salvarPesagemSemLock(o);
  var row=idx+2;
  var st=s(o.statusPeso).replace(/(Finalizado\s*[-—]\s*)+/gi,"").trim();if(!/CONFORME|ATEN|EXCEDIDO/i.test(st))st="";
  var cor=st==="EXCEDIDO"?"#fce8e8":"#e8f5e9";

  /* Uma leitura e uma escrita, em vez de quinze setValue.
     Cada setValue é uma ida ao Sheets (~100 ms): a atualização levava mais de
     um segundo e, pior, ficava um segundo e meio "meio gravada" — status já
     finalizado, peso ainda antigo — bem na janela em que o sync de 3 minutos
     e o sync do Android relêem a planilha. Agora a linha muda inteira, de uma
     vez. As colunas 4 a 27 vão juntas; o que o app não mandou fica como está. */
  var faixa=sh.getRange(row,4,1,24);           // colunas 4..27
  var v=faixa.getValues()[0];
  var C=function(col){ return col-4; };         // índice dentro da faixa
  if(o.numOrdem!==undefined)  v[C(4)]=s(o.numOrdem);
  if(o.placa!==undefined)     v[C(5)]=s(o.placa);
  if(o.motorista!==undefined) v[C(6)]=s(o.motorista);
  if(o.cpf!==undefined)       v[C(7)]=s(o.cpf);
  v[C(15)]=n(o.tara);
  v[C(16)]=n(o.pesoBruto);
  v[C(17)]=n(o.cargaLiquida);
  var statusAntes=s(v[C(18)]);
  v[C(18)]=st!==""?"Finalizado - "+st:s(o.status);
  v[C(21)]=s(o.dataHoraFim);
  /* Não sobrescreve o link do Drive com "Sim": quando o app manda um
     'atualizar' depois do arquivamento, o que já está gravado vale mais. */
  v[C(22)]=_colAssinatura(o,s(v[C(22)]));
  v[C(23)]=s(o.municipio);
  v[C(24)]=s(o.estado);
  if(o.longo!==undefined)      v[C(25)]=b(o.longo)?"Sim":"Nao";
  if(o.transpCnpj!==undefined) v[C(26)]=s(o.transpCnpj);
  if(o.transpNome!==undefined) v[C(27)]=s(o.transpNome);
  faixa.setValues([v]);

  if(st!==""){sh.getRange(row,1,1,25).setBackground(cor);sh.getRange(row,18).setFontWeight("bold").setFontColor(st==="EXCEDIDO"?"#c0392b":"#1a5c45");}
  /* O app reenvia a mesma pesagem de propósito (fila + sync + Android). Contrato
     e estoque são RECALCULADOS do zero a partir das pesagens, então repetir não
     soma nada em dobro — antes a baixa era uma soma, e cada reenvio de um
     ticket finalizado tirava a carga do estoque outra vez.
     (A condição antiga comparava com "ATENÇÃO", com acento, e o status chega
     como "ATENCAO": esses tickets nunca atualizavam nada.) */
  var jaEstavaFinalizado=statusAntes.toLowerCase().indexOf("finaliz")>=0;
  if(st!==""){
    recalcularVolumeContratos();
    _atualizarEstoque();
  }
  return{ok:true,id:s(o.id),atualizado:true,repetido:jaEstavaFinalizado};
}

/* ══ PESAGENS DUPLICADAS ════════════════════════════════════════
   Herança do envio simultâneo sem cadeado: o mesmo id em duas ou mais linhas.
   O app soma tudo por id — carga, saldo de contrato, "falta emitir" — então
   cada dupla conta duas vezes. Aqui se acha e se junta: fica a linha mais
   completa (finalizada, com peso, com assinatura, mais recente) e as outras
   vão para a aba Pesagem_Duplicadas, de onde dá para trazer de volta. Nada é
   apagado. */
function _pontuarLinhaPesagem(r){
  var p=0;
  if(s(r[17]).toLowerCase().indexOf("finaliz")>=0) p+=100;
  if(n(r[16])>0) p+=50;                           // carga líquida
  if(s(r[21]).indexOf("http")===0) p+=20;         // assinatura no Drive
  if(s(r[20])) p+=10;                             // data/hora fim
  if(s(r[30])) p+=5;                              // ordem de carregamento
  if(s(r[27])==="Sim") p+=5;                      // NFA autorizada
  return p;
}
function verificarPesagensDuplicadas(){
  try{
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Pesagem");
    if(!sh||sh.getLastRow()<2) return {ok:true,grupos:[],linhas_extras:0};
    var nCols=Math.min(sh.getLastColumn(),31);
    var dados=sh.getRange(2,1,sh.getLastRow()-1,nCols).getValues();
    var porId={};
    for(var i=0;i<dados.length;i++){
      var id=s(dados[i][0]); if(!id) continue;
      (porId[id]=porId[id]||[]).push({linha:i+2,r:dados[i]});
    }
    var grupos=[], extras=0;
    for(var k in porId){
      if(porId[k].length<2) continue;
      var g=porId[k].slice().sort(function(a,b){ return _pontuarLinhaPesagem(b.r)-_pontuarLinhaPesagem(a.r) || b.linha-a.linha; });
      grupos.push({id:k,placa:s(g[0].r[4]),data:fmtD(g[0].r[1]),fica:g[0].linha,
        saem:g.slice(1).map(function(x){return x.linha;})});
      extras+=g.length-1;
    }
    return {ok:true,grupos:grupos,linhas_extras:extras};
  }catch(e){ return {ok:false,erro:e.message}; }
}
function juntarPesagensDuplicadas(){
  return _comLock(function(){
    try{
      var v=verificarPesagensDuplicadas();
      if(!v.ok) return v;
      if(!v.grupos.length) return {ok:true,movidas:0,grupos:0};
      var ss=SpreadsheetApp.openById(PLANILHA_ID);
      var sh=ss.getSheetByName("Pesagem");
      var dest=ss.getSheetByName("Pesagem_Duplicadas");
      var nCols=sh.getLastColumn();
      if(!dest){
        dest=ss.insertSheet("Pesagem_Duplicadas");
        var cab=sh.getRange(1,1,1,nCols).getValues()[0];
        dest.getRange(1,1,1,nCols).setValues([cab]).setFontWeight("bold").setBackground("#8e44ad").setFontColor("#fff");
        dest.setFrozenRows(1);
      }
      // de baixo para cima, para o número das linhas não andar enquanto se apaga
      var linhas=[];
      v.grupos.forEach(function(g){ g.saem.forEach(function(l){ linhas.push(l); }); });
      linhas.sort(function(a,b){ return b-a; });
      for(var i=0;i<linhas.length;i++){
        var vals=sh.getRange(linhas[i],1,1,nCols).getValues();
        dest.appendRow(vals[0].concat(["movida em "+agora()]));
        sh.deleteRow(linhas[i]);
      }
      recalcularVolumeContratos();     // o entregue/saldo estava inflado pelas duplas
      _atualizarEstoque();
      return {ok:true,movidas:linhas.length,grupos:v.grupos.length};
    }catch(e){ return {ok:false,erro:e.message}; }
  });
}

function listarPesagens(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var sh=ss.getSheetByName("Pesagem");
  if(!sh||sh.getLastRow()<2)return{ok:true,ordens:[]};

  // Map de tickets com NFA emitida (nº + link do Drive + SACAS) — aba NFAs_Emitidas
  // Soma as sacas de TODAS as NFAs do mesmo ticket (NF antecipada + complemento),
  // para o app saber quanto do que já foi expedido ainda está sem NF.
  var ticketsComNFA={};
  var shN=ss.getSheetByName("NFAs_Emitidas");
  if(shN&&shN.getLastRow()>1){
    var nCn=Math.min(shN.getLastColumn(),11); // Nº, Ticket, Contrato, Emit, Dest, Sacas(6), Data, Drive(8), Reg(9), Peso kg(10), XML(11)
    var nfaRows=shN.getRange(2,1,shN.getLastRow()-1,nCn).getValues();
    for(var k=0;k<nfaRows.length;k++){
      var tk=s(nfaRows[k][1]);
      if(!tk) continue;
      if(!ticketsComNFA[tk]) ticketsComNFA[tk]={numero:"",drive:"",xml:"",sacas:0,kg:0,qtd:0,lista:[]};
      ticketsComNFA[tk].numero=s(nfaRows[k][0]);
      ticketsComNFA[tk].drive=s(nfaRows[k][7]);
      if(nCn>=11 && s(nfaRows[k][10])) ticketsComNFA[tk].xml=s(nfaRows[k][10]);
      // cada nota do ticket, com o seu PDF e o seu XML (um ticket pode ter duas)
      ticketsComNFA[tk].lista.push({numero:s(nfaRows[k][0]),drive:s(nfaRows[k][7]),
        xml:(nCn>=11?s(nfaRows[k][10]):""),
        kg:Math.round((nCn>=10&&n(nfaRows[k][9]))||n(nfaRows[k][5])*60)});
      var scLin=n(nfaRows[k][5]);
      var kgLin=nCn>=10?n(nfaRows[k][9]):0;      // kg exato (NFAs novas)
      if(!kgLin) kgLin=scLin*60;                 // NFAs antigas: converte das sacas
      ticketsComNFA[tk].sacas+=scLin;
      ticketsComNFA[tk].kg+=kgLin;
      ticketsComNFA[tk].qtd++;
    }
  }

  // Contratos de venda SEM nota: as cargas deles não aguardam NF
  var ctSemNF={};
  var shCt=ss.getSheetByName(ABA_CONTRATOS);
  if(shCt&&shCt.getLastRow()>1&&shCt.getLastColumn()>=COL.SEM_NF){
    var ctR=shCt.getRange(2,1,shCt.getLastRow()-1,COL.SEM_NF).getValues();
    for(var c1=0;c1<ctR.length;c1++)
      if(s(ctR[c1][COL.SEM_NF-1])==="Sim") ctSemNF[_ctKey(ctR[c1][COL.ID-1])]=1;
  }

  var nCols=Math.min(sh.getLastColumn(),PES_COL_SEM_NF_POR); // 31 = ordem de carregamento · 32/33 = venda sem nota
  var dados=sh.getRange(2,1,sh.getLastRow()-1,nCols).getValues();
  var ordens=[];
  for(var i=0;i<dados.length;i++){
    var r=dados[i];if(!s(r[0]))continue;
    var st=s(r[17]);var sp=st.replace(/(Finalizado\s*[-—]\s*)+/gi,"").trim();
    var idTicket=s(r[0]);
    // "Sim"/"Nao" no ticket manda; vazio segue o contrato
    var semTk=s(r[PES_COL_SEM_NF-1]);
    var semCt=!!ctSemNF[_ctKey(r[3])];
    var semNF=semTk==="Sim" || (semTk!=="Nao" && semCt);
    ordens.push({
      id:idTicket,dataEntrada:fmtD(r[1]),horaEntrada:fmtH(r[2]),
      numOrdem:s(r[3]),placa:s(r[4]),motorista:s(r[5]),cpf:s(r[6]),
      eixosDianteiro:n(r[7]),eixosSimples:n(r[8]),eixosDuplos:n(r[9]),
      eixosTriplos:n(r[10]),totalEixos:n(r[11]),formulaEixos:s(r[12]),
      pbtMax:n(r[13]),limPeso:n(r[13]),tara:n(r[14]),
      pesoBruto:n(r[15]),cargaLiquida:n(r[16]),status:st,
      funcionario:s(r[18]),obs:s(r[19]),dataHoraFim:fmtDH(r[20]),statusPeso:sp,
      /* A coluna 22 (Assinatura) era PULADA aqui: ia de dataHoraFim (col 21)
         direto para municipio (col 23). Por isso o ticket aberto em outro
         aparelho dizia "sem assinatura" mesmo com a nota assinada — o campo
         nunca saía do servidor. */
      assinatura:r[21]?_urlImagemDrive(s(r[21])):"",
      municipio:r[22]?s(r[22]):"",estado:r[23]?s(r[23]):"",
      longo:r[24]?s(r[24])==="Sim":false,
      transpCnpj:r[25]?s(r[25]):"",transpNome:r[26]?s(r[26]):"",
      nfa_emitida:!!ticketsComNFA[idTicket],
      nfa_numero:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].numero:"",
      nfa_drive_url:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].drive:"", // [NFA-AUTORIZACAO]
      nfa_xml_url:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].xml:"",     // XML arquivado na pasta da pesagem
      nfa_lista:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].lista:[],      // todas as notas do ticket
      nfa_sacas:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].sacas:0,      // sacas já emitidas em NFA (soma)
      nfa_kg:ticketsComNFA[idTicket]?Math.round(ticketsComNFA[idTicket].kg):0,// kg já emitidos em NFA (soma)
      nfa_qtd:ticketsComNFA[idTicket]?ticketsComNFA[idTicket].qtd:0,          // quantas NFAs o ticket já tem
      nfa_autorizada:(r[27]?s(r[27])==="Sim":false),                          // [NFA-AUTORIZACAO] col 28
      nfa_autorizada_por:(r[28]?s(r[28]):""),                                  // [NFA-AUTORIZACAO] col 29
      ordem_url:(r[30]?s(r[30]):""),                                           // col 31 — ordem de carregamento anexada pelo Adm
      sem_nf:semNF,                                                            // venda sem nota: não aguarda NF
      sem_nf_origem:semNF?(semTk==="Sim"?"ticket":"contrato"):"",
      sem_nf_ticket:semTk,                                                     // o que está marcado no próprio ticket
      sem_nf_por:(semTk?s(r[PES_COL_SEM_NF_POR-1]):"")
    });
  }
  return{ok:true,ordens:ordens};
}

function salvarContrato(c){
  // Compat: cadastro vindo do formato antigo de pesagem
  var dados={
    id:c.n, produto:c.p, safra:c.safra, volume_total:c.vol, obs:c.o,
    balanca:n(c.bal)||1, emitente:c.emitente, tipo_nota:c.tipo_nota,
    destinatario_nome:c.destinatario_nome, destinatario_ie:c.destinatario_ie,
    destinatario_cnpj:c.destinatario_cnpj, destinatario_email:c.destinatario_email,
    destinatario_whatsapp:c.destinatario_whatsapp, grupo_produto:c.grupo_produto,
    tipo_operacao:c.tipo_operacao, unidade:c.unidade, valor_unitario:c.valor_unitario,
    origem_mercadoria:c.origem_mercadoria, responsavel_frete:c.responsavel_frete,
    info_complementar:c.info_complementar, dispositivo_legal:c.dispositivo_legal,
    wa_classificador:c.waClas||c.wa_classificador, wa_comprador:c.waComp||c.wa_comprador,
    email_classificador:c.emClas||c.email_classificador, email_comprador:c.emComp||c.email_comprador
  };
  return salvarContratoUnico(dados);
}

function listarContratos(){
  var u=listarContratosUnico({});
  if(!u.ok) return u;
  var contratos=u.contratos.filter(function(c){return c.status!=="Inativo"&&c.status!=="Nao";})
    .map(function(c){
      return {n:c.id, d:c.criado_em, p:c.produto, safra:c.safra, vol:c.volume_total,
        o:c.obs, bal:c.balanca||1, lib:!!c.liberado, arq:!!c.arquivado, semNF:!!c.sem_nf,
        waClas:c.wa_classificador||"", waComp:c.wa_comprador||"",
        emClas:c.email_classificador||"", emComp:c.email_comprador||""};
    });
  return{ok:true,contratos:contratos};
}

function delContrato(num){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName(ABA_CONTRATOS);
  if(!sh||sh.getLastRow()<2)return{ok:false};
  var dados=sh.getRange(2,1,sh.getLastRow()-1,NUM_COLS_CONTRATO).getValues();
  for(var i=0;i<dados.length;i++){
    if(s(dados[i][COL.ID-1])===s(num)){sh.getRange(i+2,COL.STATUS).setValue("Inativo");return{ok:true};}
  }
  return{ok:false};
}

// ══════════════════════════════════════════════════════════════
// RECEPÇÃO
// ══════════════════════════════════════════════════════════════
/* Mesma serialização da pesagem: o app reenvia a recepção quando a resposta se
   perde, e dois envios ao mesmo tempo gravavam a carga duas vezes. */
function salvarRecepcao(o){ return _comLock(function(){ return _salvarRecepcaoSemLock(o); }); }
function _salvarRecepcaoSemLock(o){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var sh=ss.getSheetByName("Recepcao");
  if(!sh){configurarPlanilha();sh=ss.getSheetByName("Recepcao");}
  if(sh.getLastRow()>1){
    var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
    for(var i=0;i<ids.length;i++){if(s(ids[i][0])===s(o.id))return _atualizarRecepcaoNaLinha(sh,i+2,o);}
  }
  var linha=[s(o.id),s(o.data),s(o.hora),s(o.safra),s(o.talhaoCod),s(o.talhaoNome),s(o.cultura),s(o.variedade),s(o.placa),s(o.motorista),s(o.cpf),s(o.tipoCaminhao),n(o.balanca)||0,n(o.tara),n(o.bruto),n(o.umidade),n(o.impureza),n(o.descUmidadeKg),n(o.descImpurezaKg),n(o.pesoLiquidoKg),n(o.sacas),n(o.scHa),s(o.status||"Finalizado"),s(o.funcionario),s(o.dataHoraFim||agora()),s(o.obs)];
  sh.appendRow(linha);
  sh.getRange(sh.getLastRow(),1,1,linha.length).setBackground("#e8f5e9");
  _atualizarEstoque();
  return{ok:true,id:s(o.id)};
}

/* Recepção reenviada (mesmo id): atualiza a linha.
   Esta rotina escrevia UMA COLUNA À ESQUERDA do certo desde que a coluna
   Balanca (13) entrou na aba: a tara ia para Balanca, o bruto para Tara... as
   sacas para Peso_Liquido e o sc/ha para Sacas. Uma recepção reenviada ficava
   com a quantidade errada, e o estoque junto. Agora as colunas 14 a 23 vão
   de uma vez, no lugar certo, e a data de fim vai para a 25. */
function _atualizarRecepcaoNaLinha(sh,row,o){
  sh.getRange(row,14,1,10).setValues([[n(o.tara),n(o.bruto),n(o.umidade),n(o.impureza),
    n(o.descUmidadeKg),n(o.descImpurezaKg),n(o.pesoLiquidoKg),n(o.sacas),n(o.scHa),s(o.status||"Finalizado")]]);
  sh.getRange(row,25).setValue(s(o.dataHoraFim||agora()));
  _atualizarEstoque();
  return{ok:true,atualizado:true};
}
function atualizarRecepcao(o){
  return _comLock(function(){
    var sh=SpreadsheetApp.openById(PLANILHA_ID).getSheetByName("Recepcao");
    if(sh&&sh.getLastRow()>1){
      var ids=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
      for(var i=0;i<ids.length;i++){ if(s(ids[i][0])===s(o.id)) return _atualizarRecepcaoNaLinha(sh,i+2,o); }
    }
    return _salvarRecepcaoSemLock(o);
  });
}
/* Linha que a rotina antiga deixou deslocada: a coluna sc_ha (22) ficou com o
   texto do status. Devolve a linha no lugar certo, para leitura — a planilha
   não é mexida. Balanca e Funcionario dessa linha se perderam na época. */
function _linhaRecepcao(r){
  if(s(r[21]).toLowerCase().indexOf("finaliz")<0) return r;
  var c=r.slice();
  for(var i=22;i>=13;i--) c[i]=r[i-1];
  c[12]=0; c[24]=r[23]; c[23]="";
  return c;
}

function listarRecepcoes(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName("Recepcao");
  if(!sh||sh.getLastRow()<2)return{ok:true,recepcoes:[]};
  var dados=sh.getRange(2,1,sh.getLastRow()-1,26).getValues();
  var lista=[];
  for(var i=0;i<dados.length;i++){
    var r=_linhaRecepcao(dados[i]);if(!s(r[0]))continue;
    // Colunas alinhadas ao cabeçalho: 13 Tara,14 Bruto,15 Umid,16 Impur,17 DescU,18 DescI,
    // 19 PesoLiq,20 Sacas,21 sc_ha,22 Status,23 Funcionario,24 DataHora_Fim,25 Obs
    lista.push({id:s(r[0]),data:fmtD(r[1]),hora:fmtH(r[2]),safra:s(r[3]),talhaoCod:s(r[4]),talhaoNome:s(r[5]),cultura:s(r[6]),variedade:s(r[7]),placa:s(r[8]),motorista:s(r[9]),cpf:s(r[10]),tipoCaminhao:s(r[11]),balanca:n(r[12]),tara:n(r[13]),bruto:n(r[14]),umidade:n(r[15]),impureza:n(r[16]),descUmidadeKg:n(r[17]),descImpurezaKg:n(r[18]),pesoLiquidoKg:n(r[19]),sacas:n(r[20]),scHa:n(r[21]),status:s(r[22]),funcionario:s(r[23]),dataHoraFim:fmtDH(r[24]),obs:s(r[25])});
  }
  return{ok:true,recepcoes:lista};
}

// ══════════════════════════════════════════════════════════════
// TALHÕES
// ══════════════════════════════════════════════════════════════
function salvarTalhao(t){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName("Talhoes");
  if(!sh){configurarPlanilha();sh=ss.getSheetByName("Talhoes");}
  if(sh.getLastRow()>1){
    var todos=sh.getRange(2,1,sh.getLastRow()-1,6).getValues();
    for(var i=0;i<todos.length;i++){
      if(s(todos[i][0])===s(t.cod)&&s(todos[i][2])===s(t.safra)&&s(todos[i][5])===s(t.variedade)){
        var row=i+2;
        sh.getRange(row,2).setValue(s(t.nome));sh.getRange(row,4).setValue(n(t.areaTotal));
        sh.getRange(row,5).setValue(s(t.cultura));sh.getRange(row,7).setValue(n(t.areaVariedade));
        sh.getRange(row,8).setValue(s(t.ativo||"Sim"));sh.getRange(row,10).setValue(s(t.obs));
        return{ok:true,atualizado:true};
      }
    }
  }
  sh.appendRow([s(t.cod),s(t.nome),s(t.safra),n(t.areaTotal),s(t.cultura),s(t.variedade),n(t.areaVariedade),s(t.ativo||"Sim"),agora(),s(t.obs)]);
  return{ok:true,id:s(t.cod)};
}

function listarTalhoes(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName("Talhoes");
  if(!sh||sh.getLastRow()<2)return{ok:true,talhoes:[]};
  var dados=sh.getRange(2,1,sh.getLastRow()-1,10).getValues();
  var lista=[];
  for(var i=0;i<dados.length;i++){
    var r=dados[i];if(!s(r[0])||s(r[7])==="Nao")continue;
    lista.push({cod:s(r[0]),nome:s(r[1]),safra:s(r[2]),areaTotal:n(r[3]),cultura:s(r[4]),variedade:s(r[5]),areaVariedade:n(r[6]),ativo:s(r[7]),obs:s(r[9])});
  }
  return{ok:true,talhoes:lista};
}

function delTalhao(cod){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName("Talhoes");
  if(!sh||sh.getLastRow()<2)return{ok:false};
  var cods=sh.getRange(2,1,sh.getLastRow()-1,1).getValues();
  for(var i=0;i<cods.length;i++){if(s(cods[i][0])===s(cod)){sh.getRange(i+2,8).setValue("Nao");return{ok:true};}}
  return{ok:false};
}

// ══════════════════════════════════════════════════════════════
// PERMISSÕES (Funcionários) — sincroniza acesso/balança entre aparelhos
// ══════════════════════════════════════════════════════════════
function _shPermissoes(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var sh=ss.getSheetByName("Permissoes");
  if(!sh){
    sh=ss.insertSheet("Permissoes");
    sh.appendRow(["Email","Modulos","Balanca","Atualizado"]);
    sh.getRange(1,1,1,4).setFontWeight("bold");
  }
  return sh;
}

function listarPermissoes(){
  var sh=_shPermissoes();
  if(sh.getLastRow()<2)return{ok:true,permissoes:[]};
  var dados=sh.getRange(2,1,sh.getLastRow()-1,3).getValues();
  var lista=[];
  for(var i=0;i<dados.length;i++){
    var email=s(dados[i][0]);if(!email)continue;
    lista.push({email:email, modulos:s(dados[i][1]), bal:n(dados[i][2])});
  }
  return{ok:true,permissoes:lista};
}

function salvarPermissoes(permissoes){
  var sh=_shPermissoes();
  // Sobrescreve toda a lista (o app envia o conjunto completo); mantém o cabeçalho
  if(sh.getLastRow()>1)sh.getRange(2,1,sh.getLastRow()-1,sh.getLastColumn()).clearContent();
  if(!permissoes||!permissoes.length)return{ok:true};
  var linhas=[];
  for(var i=0;i<permissoes.length;i++){
    var p=permissoes[i];if(!p||!p.email)continue;
    var mods=p.modulos;
    if(Object.prototype.toString.call(mods)==="[object Array]")mods=mods.join(",");
    linhas.push([s(p.email), s(mods), n(p.bal), agora()]);
  }
  if(linhas.length)sh.getRange(2,1,linhas.length,4).setValues(linhas);
  return{ok:true,salvos:linhas.length};
}

// ══════════════════════════════════════════════════════════════
// ESTOQUE
// ══════════════════════════════════════════════════════════════
/* A aba Estoque é RECALCULADA do zero, nunca somada:
     ENTRADAS = recepções finalizadas (aba Recepcao), por safra e cultura;
     SAÍDAS   = pesagens finalizadas (aba Pesagem), pelo contrato de cada uma;
     SALDO    = entradas − saídas.
   Antes a saída era gravada com o nome do produto do CONTRATO, que é o nome
   inteiro da SEFAZ ("SOJA TRANSGENICA EM GRAO KG PRODUTOR/EXTRATOR") e com a
   safra do contrato ("2025/2026"). Nunca coincidia com a linha da colheita
   ("2025/26" · "Soja"), então cada venda abria uma linha nova, com entrada 0,
   e o saldo de Soja/Milho/Sorgo não baixava. A tabela enchia de nomes de nota
   fiscal e o estoque de verdade ficava parado.
   Agora o produto do contrato é reduzido ao GRUPO (a 1ª palavra: SOJA, MILHO,
   SORGO — a mesma regra do painel do app) e a saída cai na linha da colheita
   daquele grupo.
   Não há lista fixa de culturas. Entra na aba, sozinha:
   - toda cultura que tiver recepção lançada (a cultura vem do talhão);
   - todo produto com contrato ativo e carga expedida, mesmo sem recepção —
     o que é vendido direto, como a laranja que sai do pomar. */
function _normEst(v){
  var t=s(v);
  try{ t=t.normalize("NFD").replace(/[̀-ͯ]/g,""); }catch(e){}
  return t.toUpperCase().replace(/\s+/g," ").trim();
}
function _grupoEst(v){ return _normEst(v).split(/[\s\-]/)[0]; }
// "MILHO" e "milho" são a mesma cultura; na tabela aparece "Milho"
function _tituloEst(v){
  return s(v).replace(/\s+/g," ").trim().toLowerCase().replace(/(^|\s)\S/g,function(c){ return c.toUpperCase(); });
}
/* Os dois anos da safra, para casar a do contrato com a da colheita:
   "2025/26", "2025/2026" e "2025/26 Safrinha" → "2025/2026". Sem ano, "". */
function _anosSafra(v){
  var m=/(\d{4})\s*[\/\-]\s*(\d{4}|\d{2})(?!\d)/.exec(s(v));
  if(m) return m[1]+"/"+(m[2].length===2 ? m[1].substring(0,2)+m[2] : m[2]);
  m=/(\d{4})/.exec(s(v));
  return m ? m[1]+"/"+m[1] : "";
}
function _r2(x){ return Math.round(n(x)*100)/100; }
/* Nome curto do produto de um contrato, para a linha de quem não tem colheita:
   "HORTIFRUTIGRANJEIROS - LARANJA IN NATURA" → "LARANJA";
   "FEIJAO CARIOCA EM GRAO KG PRODUTOR" → "FEIJAO". */
function _curtoEst(v){
  var p=_normEst(v), tr=p.indexOf(" - ");
  return (tr>=0 ? p.substring(tr+3) : p).split(/[\s\-]/)[0] || _grupoEst(v);
}

function _montarEstoque(ss){
  // 1) ENTRADAS — recepções finalizadas, uma vez cada (id repetido não conta 2x)
  var linhas={}, ordem=[], vistosR={}, tortas=0;
  var shR=ss.getSheetByName("Recepcao");
  if(shR&&shR.getLastRow()>1){
    var nc=Math.min(Math.max(23,shR.getLastColumn()),shR.getMaxColumns());
    var R=shR.getRange(2,1,shR.getLastRow()-1,nc).getValues();
    for(var j=0;j<R.length;j++){
      var bruta=R[j], r=_linhaRecepcao(bruta);
      if(r!==bruta) tortas++;
      var idR=s(r[0]); if(idR){ if(vistosR[idR]) continue; vistosR[idR]=1; }
      var safra=s(r[3]).replace(/\s+/g," ").trim(), cultura=s(r[6]), sacas=n(r[20]);
      if(!safra||!_normEst(cultura)||!sacas) continue;
      var stR=s(r[22]).toLowerCase();
      if(stR && stR.indexOf("finaliz")<0) continue;          // recepção ainda aberta
      var k=safra.toLowerCase()+"|"+_normEst(cultura);
      if(!linhas[k]){
        linhas[k]={safra:safra,cultura:_tituloEst(cultura),grupo:_grupoEst(cultura),anos:_anosSafra(safra),ent:0,sai:0};
        ordem.push(k);
      }
      linhas[k].ent+=sacas;
    }
  }

  // 2) CONTRATOS — de que grupo e de que safra é cada um
  var temColheita={};
  ordem.forEach(function(k){ temColheita[linhas[k].grupo]=1; });
  var contr={}, listaC=[];
  var shC=ss.getSheetByName(ABA_CONTRATOS);
  if(shC&&shC.getLastRow()>1){
    var C=shC.getRange(2,1,shC.getLastRow()-1,NUM_COLS_CONTRATO).getValues();
    for(var i=0;i<C.length;i++){
      var id=s(C[i][COL.ID-1]); if(!id) continue;
      var stC=s(C[i][COL.STATUS-1]);
      if(stC==="Inativo"||stC==="Nao") continue;              // contrato apagado no app
      if(s(C[i][COL.UNIDADE-1]).toUpperCase().indexOf("CAB")===0) continue;   // gado não é estoque de grão
      var prod=s(C[i][COL.PRODUTO-1]), g=_grupoEst(prod), curto=_curtoEst(prod);
      if(!g) continue;
      /* "HORTIFRUTIGRANJEIROS - LARANJA IN NATURA" começa pela categoria, não
         pelo produto. Se a colheita foi lançada como "Laranja", é o nome curto
         que casa com ela. */
      if(!temColheita[g] && temColheita[curto]) g=curto;
      var c={grupo:g,curto:curto,produto:prod,anos:_anosSafra(C[i][COL.SAFRA-1]),volSc:n(C[i][COL.VOL_TOTAL-1])/60,entSc:0,
             arq:(stC==="Arquivado")};
      contr[_ctKey(id)]=c; listaC.push(c);
    }
  }

  // 3) SAÍDAS — pesagens finalizadas, uma vez cada, somadas por grupo e safra
  var vend={}, vistosP={};
  var shP=ss.getSheetByName("Pesagem");
  if(shP&&shP.getLastRow()>1){
    var P=shP.getRange(2,1,shP.getLastRow()-1,18).getValues();
    for(var q=0;q<P.length;q++){
      var idP=s(P[q][0]); if(!idP||vistosP[idP]) continue;
      if(s(P[q][17]).toLowerCase().indexOf("finaliz")<0) continue;
      var ct=contr[_ctKey(P[q][3])]; if(!ct) continue;
      vistosP[idP]=1;
      var sc=n(P[q][16])*1000/60;
      if(!sc) continue;
      ct.entSc+=sc;
      if(!vend[ct.grupo]) vend[ct.grupo]={};
      vend[ct.grupo][ct.anos]=(vend[ct.grupo][ct.anos]||0)+sc;
    }
  }

  // 4) cada saída na linha da colheita do seu grupo
  var porGrupo={};
  ordem.forEach(function(k){ var L=linhas[k]; (porGrupo[L.grupo]=porGrupo[L.grupo]||[]).push(L); });
  Object.keys(vend).forEach(function(g){
    var rg=porGrupo[g];
    if(!rg) return;                                  // vendido sem colheita lançada: linha própria, no fim
    rg.sort(function(a,b){ return a.anos<b.anos?-1:a.anos>b.anos?1:0; });      // safra mais antiga primeiro
    Object.keys(vend[g]).forEach(function(anos){
      var v=vend[g][anos];
      // a safra do contrato escolhe a linha; contrato sem safra (ou de safra
      // que não tem colheita lançada) é repartido pelas linhas do grupo
      var alvo=anos ? rg.filter(function(L){ return L.anos===anos; }) : [];
      if(!alvo.length) alvo=rg;
      var tot=0; alvo.forEach(function(L){ tot+=L.ent; });
      alvo.forEach(function(L,ix){ L.sai+= tot>0 ? v*L.ent/tot : (ix===0?v:0); });
    });
    /* Vendeu de uma safra mais do que ela colheu: o grão saiu do mesmo silo,
       então o que passa abate das outras safras do grupo. Sem isso uma linha
       zerava e a outra ficava com saldo que não existe. */
    var excesso=0;
    rg.forEach(function(L){ if(L.sai>L.ent){ excesso+=L.sai-L.ent; L.sai=L.ent; } });
    rg.forEach(function(L){ if(excesso>0 && L.ent>L.sai){ var pega=Math.min(L.ent-L.sai,excesso); L.sai+=pega; excesso-=pega; } });
    if(excesso>0) rg[rg.length-1].sai+=excesso;      // vendeu mais do que o grupo todo colheu
  });

  // 5) COMPROMETIDO — o que os contratos ainda têm a entregar, por grupo
  var compG={};
  // contrato arquivado está encerrado: o que sobrou dele não vai mais ser entregue
  listaC.forEach(function(c){ if(c.arq) return; compG[c.grupo]=(compG[c.grupo]||0)+Math.max(0,c.volSc-c.entSc); });

  var saida=ordem.map(function(k){ return linhas[k]; });
  saida.sort(function(a,b){
    return a.grupo<b.grupo?-1:a.grupo>b.grupo?1:(a.anos<b.anos?-1:a.anos>b.anos?1:(a.safra<b.safra?-1:a.safra>b.safra?1:0));
  });
  var comp={}, jaComp={};
  saida.forEach(function(L){
    if(jaComp[L.grupo]) return; jaComp[L.grupo]=1;
    comp[L.safra+"|"+L.cultura]={safra:L.safra,cultura:L.cultura,comprometido_sc:_r2(compG[L.grupo]||0)};
  });
  /* Produto que só é vendido e não passa pela recepção (a laranja, que sai
     direto do pomar; ou uma cultura nova que ainda não teve recepção lançada):
     não há colheita, mas há contrato ativo com carga expedida. Entra com
     entrada 0 e o nome curto, uma linha por produto, depois das colhidas. */
  var soVenda={}, ordemV=[];
  listaC.forEach(function(c){
    if(porGrupo[c.grupo] || !(c.entSc>0)) return;
    if(soVenda[c.curto]===undefined){ soVenda[c.curto]=0; ordemV.push(c.curto); }
    soVenda[c.curto]+=c.entSc;
  });
  ordemV.sort();
  ordemV.forEach(function(nome){
    saida.push({safra:"",cultura:_tituloEst(nome),grupo:nome,anos:"",ent:0,sai:soVenda[nome]});
  });
  return {linhas:saida,comprometido:comp,recepcoes_desalinhadas:tortas};
}

/* Grava a aba Estoque inteira. As linhas que sobram são APAGADAS (não só
   limpas): a aba virou "Tabela" do Sheets, e linha em branco ficava no meio
   dela. */
function _gravarEstoque(ss,est){
  var sh=ss.getSheetByName("Estoque");
  if(!sh){
    sh=ss.insertSheet("Estoque");
    sh.getRange(1,1,1,6).setValues([["Safra","Cultura","Entradas_sc","Saidas_sc","Saldo_sc","Ultima_Atualizacao"]])
      .setBackground("#0f6e56").setFontColor("#fff").setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  var now=agora();
  var linhas=est.linhas.map(function(L){
    return [L.safra,L.cultura,_r2(L.ent),_r2(L.sai),_r2(Math.max(0,L.ent-L.sai)),now];
  });
  var antes=Math.max(0,sh.getLastRow()-1);
  if(linhas.length) sh.getRange(2,1,linhas.length,6).setValues(linhas);
  var sobra=antes-linhas.length;
  if(sobra>0){
    var ini=linhas.length+2;
    if(linhas.length){
      try{ sh.deleteRows(ini,sobra); }
      catch(e){ sh.getRange(ini,1,sobra,6).clearContent(); }
    } else sh.getRange(ini,1,sobra,6).clearContent();
  }
  return linhas.length;
}
/* Chamado a cada recepção gravada e a cada pesagem finalizada. Nunca derruba
   quem chamou: a pesagem já está gravada, e o estoque se acerta na próxima. */
function _atualizarEstoque(){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    _gravarEstoque(ss,_montarEstoque(ss));
  }catch(e){ Logger.log("atualizar estoque: "+e.message); }
}
// Botão 🔄 Recalcular do app: estoque e contratos, os dois do zero
function recalcularEstoque(){
  return _comLock(function(){
    try{
      var ss=SpreadsheetApp.openById(PLANILHA_ID);
      var est=_montarEstoque(ss);
      var qt=_gravarEstoque(ss,est);
      var rc=recalcularVolumeContratos();
      return {ok:true, produtos:qt, contratos:(rc&&rc.contratos)||0,
              recepcoes_desalinhadas:est.recepcoes_desalinhadas};
    }catch(e){return {ok:false,erro:e.message};}
  });
}
/* Recalcula Vol_Entregue e Saldo de TODOS os contratos a partir das PESAGENS
   FINALIZADAS (mesma conta que o app usa na tela). Antes esses valores só eram
   somados dentro do processarNFA — que depende da nota ser registrada — então a
   coluna ficava parada e o "SALDO DO CONTRATO" impresso na NFA saía errado.
   É idempotente: recalcula do zero, corrigindo também o histórico. */
function recalcularVolumeContratos(){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    // 1) kg expedidos por contrato (col 4 = nº do contrato, 17 = carga em t, 18 = status)
    // Chave tolerante: "CS-15", "cs 15" e "CS15" são o mesmo contrato — sem isso
    // uma diferença de grafia no ticket zerava o entregue do contrato.
    var entregue={};
    var shP=ss.getSheetByName("Pesagem");
    if(shP&&shP.getLastRow()>1){
      var dp=shP.getRange(2,1,shP.getLastRow()-1,18).getValues();
      for(var i=0;i<dp.length;i++){
        var ct=_ctKey(dp[i][3]);
        if(!ct) continue;
        if(s(dp[i][17]).toLowerCase().indexOf("finalizado")<0) continue;
        entregue[ct]=(entregue[ct]||0)+n(dp[i][16])*1000;
      }
    }
    // 2) grava entregue/saldo em cada contrato (contratos em CABEÇA ficam como estão)
    var aba=ss.getSheetByName(ABA_CONTRATOS);
    if(!aba||aba.getLastRow()<2) return {ok:true,contratos:0};
    var dados=aba.getRange(2,1,aba.getLastRow()-1,NUM_COLS_CONTRATO).getValues();
    var out=[], qt=0;
    for(var r=0;r<dados.length;r++){
      var id=s(dados[r][COL.ID-1]);
      var unid=s(dados[r][COL.UNIDADE-1]).toUpperCase();
      if(!id || unid.indexOf("CAB")===0){
        out.push([n(dados[r][COL.VOL_ENTREGUE-1]), n(dados[r][COL.SALDO-1])]);
        continue;
      }
      var ent=entregue[_ctKey(id)]||0;
      out.push([ent, n(dados[r][COL.VOL_TOTAL-1])-ent]);
      qt++;
    }
    if(out.length) aba.getRange(2,COL.VOL_ENTREGUE,out.length,2).setValues(out);
    return {ok:true,contratos:qt};
  }catch(e){return {ok:false,erro:e.message};}
}

/* O app lê o estoque daqui. Vem da mesma conta que grava a aba, feita na hora
   — a aba é o espelho, não a fonte: se alguém mexer nela à mão, o app não
   herda o erro. Linha sem safra (produto só de venda) não vai: o app monta
   essas por conta própria, a partir dos contratos. */
function listarEstoque(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);
  var est=_montarEstoque(ss), now=agora(), lista=[];
  est.linhas.forEach(function(L){
    if(!L.safra) return;
    lista.push({safra:L.safra,cultura:L.cultura,entradas_sc:_r2(L.ent),saidas_sc:_r2(L.sai),
      saldo_sc:_r2(Math.max(0,L.ent-L.sai)),atualizacao:now});
  });
  return{ok:true,estoque:lista,comprometido:est.comprometido};
}

// ══════════════════════════════════════════════════════════════
// AUDIT LOG
// ══════════════════════════════════════════════════════════════
function registrarAudit(log){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);var sh=ss.getSheetByName("Audit_Log");
    if(!sh){configurarPlanilha();sh=ss.getSheetByName("Audit_Log");}
    sh.appendRow([agora(),s(log.funcionario),s(log.modulo),s(log.acao),s(log.idRegistro),s(log.campo),s(log.valorAnt),s(log.valorNovo)]);
    return{ok:true};
  }catch(e){return{ok:false,erro:e.message};}
}

// ══════════════════════════════════════════════════════════════
// FOTOS
// ══════════════════════════════════════════════════════════════
function salvarFoto(dados,pasta){
  var ref=s(dados.contrato||dados.ref)||"SEM-REF";var data=s(dados.data).replace(/\//g,"-")||"SEM-DATA";
  var placa=s(dados.placa)||"SEM-PLACA";var tipo=s(dados.tipo)||"foto";
  var base64=s(dados.base64);var mime=s(dados.mime)||"image/jpeg";
  var ext=mime.indexOf("pdf")>=0?".pdf":(mime.indexOf("png")>=0?".png":".jpg");
  // Nome do arquivo dentro da pasta da pesagem: só o tipo (ex.: PLACA.jpg, TICKET.pdf)
  var nome=tipo+ext;
  var raiz=DriveApp.getFolderById(DRIVE_ID);var pastaNome=pasta||"Fotos";
  var pastaObj=obterOuCriar(raiz,pastaNome);
  // Nível 1 — pasta do contrato/referência
  var sub=obterOuCriar(pastaObj,ref);
  // Nível 2 — pasta da pesagem (Data_Placa): agrupa fotos + ticket da mesma pesagem
  var chave=s(dados.pesagem)||(data+"_"+placa);
  chave=chave.replace(/[\/\\:*?"<>|]/g,"-");
  var ped=obterOuCriar(sub,chave);
  var bytes=Utilities.base64Decode(base64);var blob=Utilities.newBlob(bytes,mime,nome);
  /* Mesmo nome na mesma pasta = substitui (o anterior vai para a lixeira).
     Reenviar o arquivamento de um ticket — o que acontece quando a página
     morreu no meio — não pode deixar dois TICKET.pdf e duas ASSINATURA.jpg. */
  try{
    var velhos=ped.getFilesByName(nome);
    while(velhos.hasNext()) velhos.next().setTrashed(true);
  }catch(e){}
  var arq=ped.createFile(blob);arq.setSharing(DriveApp.Access.ANYONE_WITH_LINK,DriveApp.Permission.VIEW);
  /* A assinatura subia num pedido e o LINK dela ia para a planilha em OUTRO,
     disparado sem esperar resposta — e o app abre o WhatsApp 1,5 s depois de
     finalizar, o que no Android congela a página com o segundo pedido ainda no
     ar. Resultado visto na prática: ASSINATURA.jpg no Drive, coluna 22 com
     "Sim", e o ticket em qualquer outro aparelho sem assinatura. Agora o
     arquivo e o link vão no MESMO pedido: se a imagem chegou, o link chegou. */
  var naPlanilha=false;
  if(/^ASSINATURA/i.test(tipo) && s(dados.id)){
    try{ naPlanilha=!!(registrarAssinaturaUrl({id:s(dados.id),url:arq.getUrl()})||{}).ok; }catch(e){}
  }
  return{ok:true,nome:nome,url:arq.getUrl(),pasta_url:ped.getUrl(),link_na_planilha:naPlanilha};
}

// ══════════════════════════════════════════════════════════════
// BACKUP
// ══════════════════════════════════════════════════════════════
function backupSemanal(){
  try{
    var ss=SpreadsheetApp.openById(PLANILHA_ID);
    var now=Utilities.formatDate(new Date(),Session.getScriptTimeZone(),"yyyy-MM-dd");
    var nome="FAV-v2-backup-"+now;
    var raiz=DriveApp.getFolderById(DRIVE_ID);var bp;
    var it=raiz.getFoldersByName("Backup");bp=it.hasNext()?it.next():raiz.createFolder("Backup");
    var copia=ss.copy(nome);DriveApp.getFileById(copia.getId()).moveTo(bp);
    var shB=ss.getSheetByName("Backup_Info")||ss.insertSheet("Backup_Info");
    if(shB.getLastRow()<1)shB.appendRow(["Data","Nome","URL","Status","Obs"]);
    shB.appendRow([agora(),nome,copia.getUrl(),"OK","Backup automático semanal"]);
    _limparBackupsAntigos(bp,14);return{ok:true,nome:nome};   // ~2 semanas de cópias diárias
  }catch(e){return{ok:false,erro:e.message};}
}
function _limparBackupsAntigos(pasta,manter){
  var files=[];var it=pasta.getFiles();while(it.hasNext())files.push(it.next());
  if(files.length<=manter)return;
  files.sort(function(a,b){return a.getDateCreated()-b.getDateCreated();});
  for(var i=0;i<files.length-manter;i++)files[i].setTrashed(true);
}
function criarTriggerBackup(){
  ScriptApp.getProjectTriggers().forEach(function(t){if(t.getHandlerFunction()==="backupSemanal")ScriptApp.deleteTrigger(t);});
  // DIÁRIO, não semanal: com backup de segunda-feira, um problema na quarta
  // custava três dias de pesagem. Mantém as 12 cópias mais recentes (~2 semanas).
  ScriptApp.newTrigger("backupSemanal").timeBased().everyDays(1).atHour(2).create();
  SpreadsheetApp.getUi().alert("✅ Trigger criado! Backup toda segunda-feira às 02h.");
}

// ══════════════════════════════════════════════════════════════
// CONFIGURAR PLANILHA
// ══════════════════════════════════════════════════════════════
function configurarPlanilha(){
  var ss=SpreadsheetApp.openById(PLANILHA_ID);var cor="#1a5c45";
  function cab(sh,cols,c){sh.getRange(1,1,1,cols.length).setValues([cols]).setBackground(c||cor).setFontColor("#fff").setFontWeight("bold");sh.setFrozenRows(1);}
  var shP=ss.getSheetByName("Pesagem")||ss.insertSheet("Pesagem");
  // [NFA-AUTORIZACAO] colunas 28-30 acrescentadas ao fim
  cab(shP,["ID","Data","Hora","Num_Ordem","Placa","Motorista","CPF","Eixo_Diant","Eixos_S","Eixos_D","Eixos_T","Total_Eixos","Formula_Eixos","PBT_Max_t","Tara_t","Bruto_t","Carga_t","Status","Funcionario","Obs","DataHora_Fim","Assinatura","Municipio","Estado","Longo","Transp_CNPJ","Transp_Nome","NFA_Autorizada","NFA_Autorizada_Por","NFA_Autorizada_Em","Ordem_Carregamento","Sem_NF","Sem_NF_Por"]);
  criarAbaContratos(ss); // aba única Contratos (completo)
  var shR=ss.getSheetByName("Recepcao")||ss.insertSheet("Recepcao");
  cab(shR,["ID","Data","Hora","Safra","Talhao_Cod","Talhao_Nome","Cultura","Variedade","Placa","Motorista","CPF","Tipo_Caminhao","Balanca","Tara_t","Bruto_t","Umidade_pct","Impureza_pct","Desc_Umidade_kg","Desc_Impureza_kg","Peso_Liquido_kg","Sacas","sc_ha","Status","Funcionario","DataHora_Fim","Obs"]);
  var shT=ss.getSheetByName("Talhoes")||ss.insertSheet("Talhoes");
  cab(shT,["Codigo","Nome","Safra","Area_Total_ha","Cultura","Variedade","Area_Variedade_ha","Ativo","Criado_Em","Obs"]);
  var shE=ss.getSheetByName("Estoque")||ss.insertSheet("Estoque");
  cab(shE,["Safra","Cultura","Entradas_sc","Saidas_sc","Saldo_sc","Ultima_Atualizacao"],"#0f6e56");
  var shA=ss.getSheetByName("Audit_Log")||ss.insertSheet("Audit_Log");
  cab(shA,["Timestamp","Funcionario","Modulo","Acao","ID_Registro","Campo","Valor_Anterior","Valor_Novo"],"#333");
  var shBI=ss.getSheetByName("Backup_Info")||ss.insertSheet("Backup_Info");
  cab(shBI,["Data","Nome","URL","Status","Obs"],"#555");
  SpreadsheetApp.getUi().alert("✅ FAV v2 — Planilha configurada!\nAbas criadas incluindo Contratos e NFAs_Emitidas.");
}

function onOpen(){
  SpreadsheetApp.getUi().createMenu("FAV v2")
    .addItem("⚙️ Configurar planilha","configurarPlanilha")
    .addItem("💾 Backup agora","backupSemanal")
    .addItem("🔁 Criar trigger backup semanal","criarTriggerBackup")
    .addItem("🧪 Testar Drive","testarDrive")
    .addItem("📋 Testar pesagens","testeListar")
    .addItem("📦 Testar estoque","testeEstoque")
    .addItem("🤖 Testar IA","testeIA")
    .addItem("📄 Criar/verificar aba Contratos","criarAbaContratosMenu")
    .addSeparator()
    .addItem("📊 Atualizar Painel","atualizarPainel")
    .addToUi();
}

function criarAbaContratosMenu(){criarAbaContratos(SpreadsheetApp.openById(PLANILHA_ID));SpreadsheetApp.getUi().alert("✅ Aba Contratos verificada/criada!");}
function testarDrive(){try{var p=DriveApp.getFolderById(DRIVE_ID);SpreadsheetApp.getUi().alert("✅ Drive OK: "+p.getName());}catch(e){SpreadsheetApp.getUi().alert("❌ Erro: "+e.message);}}
function testeListar(){try{var r=listarPesagens();SpreadsheetApp.getUi().alert("✅ Pesagens: "+r.ordens.length);}catch(e){SpreadsheetApp.getUi().alert("❌ "+e.message);}}
function testeEstoque(){try{var r=listarEstoque();SpreadsheetApp.getUi().alert("✅ Estoque:\n"+JSON.stringify(r.estoque,null,2));}catch(e){SpreadsheetApp.getUi().alert("❌ "+e.message);}}

// ══════════════════════════════════════════════════════════════
// MÓDULO IA — Leitura com Claude Haiku
// ══════════════════════════════════════════════════════════════
var ANTHROPIC_KEY = PropertiesService.getScriptProperties().getProperty("ANTHROPIC_KEY")||"";
var ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
var MODELO_IA     = "claude-haiku-4-5-20251001";

/* NF, CT-e e CRLV chegam em PDF, e a API não recebe PDF como imagem: o bloco
   tem que ser "document". Sem isto o PDF só podia ser arquivado, não lido.
   Imagem continua indo exatamente como antes. */
function _blocoIA(frame){
  var mime=s(frame&&frame.mime)||"image/jpeg";
  if(mime.indexOf("pdf")>=0)
    return {type:"document",source:{type:"base64",media_type:"application/pdf",data:frame.base64}};
  return {type:"image",source:{type:"base64",media_type:mime,data:frame.base64}};
}
// Tamanho do anexo (o base64 cresce ~33%). Devolve "" quando cabe.
function _tamIA(frame,rot){
  var n=(frame&&frame.base64)?frame.base64.length:0;
  if(n>4500000) return (rot||"Arquivo")+" muito grande ("+(Math.round(n/1400000*10)/10)+" MB) — reduza a foto ou use um PDF menor";
  return "";
}

function lerDisplay(frames,contexto){
  if(!ANTHROPIC_KEY)return{ok:false,erro:"ANTHROPIC_KEY não configurada"};
  if(!frames||!frames.length)return{ok:false,erro:"Nenhum frame enviado"};
  frames=frames.slice(0,3);
  for(var fi=0;fi<frames.length;fi++){var _e=_tamIA(frames[fi],"Arquivo do frame "+(fi+1));if(_e)return{ok:false,erro:_e};}
  var prompt="Você é um sistema especializado em leitura de balanças de caminhão. A imagem pode ser de DOIS tipos:\n\n(A) DISPLAY DIGITAL (LED/LCD): leia o número diretamente. Alguns dígitos podem piscar/apagar (efeito estroboscópio) — use o valor mais frequente entre os frames.\n\n(B) BALANÇA MECÂNICA DE BRAÇO (romana), com 3 réguas/cursores deslizantes. Neste caso SOME as três leituras, olhando a linha/seta indicadora de cada cursor (não os números vizinhos):\n1) Cursor PRINCIPAL (janela/régua superior, números grandes): valor em MILHARES de kg -> multiplique por 1000 (ex.: 37 -> 37000).\n2) Cursor das CENTENAS (régua do meio, marcas 0,100,...,900): use o valor apontado (ex.: 100).\n3) Cursor das DEZENAS (régua de baixo, marcas 0,10,20,...,90): use o valor apontado (ex.: 20).\nPeso = (principal x 1000) + centenas + dezenas. Exemplos REAIS desta balança: (a) 37 + 100 + 20 = 37120 kg; (b) 30 + 600 + 30 = 30630 kg; (c) 26 + 500 + 0 = 26500 kg.\n\nCONTEXTO: "+s(contexto||"Balança agrícola, peso em kg")+"\n\nREGRAS:\n- Retorne APENAS JSON, sem texto adicional\n- Peso em kg, número inteiro positivo\n- Valores típicos: entre 3.000 kg e 80.000 kg\n- Se a leitura for incerta (cursor entre marcas, foto ruim), retorne confianca: baixa\n\nFORMATO DE RESPOSTA (JSON puro, sem markdown):\n{\"peso_kg\": 37120, \"confianca\": \"alta\", \"tipo\": \"mecanica\", \"leituras\": [37120], \"obs\": \"\"}";
  var content=[];var framesValidos=0;
  frames.forEach(function(frame){if(!frame||!frame.base64)return;content.push(_blocoIA(frame));framesValidos++;});
  if(framesValidos===0)return{ok:false,erro:"Nenhum frame válido"};
  content.push({type:"text",text:prompt});
  var payload={model:MODELO_IA,max_tokens:256,messages:[{role:"user",content:content}]};
  Logger.log("lerDisplay: enviando "+framesValidos+" frame(s)");
  var resp;
  try{resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify(payload),muteHttpExceptions:true});}
  catch(e){return{ok:false,erro:"Erro de rede: "+e.message};}
  var code=resp.getResponseCode();var body=resp.getContentText();
  if(code!==200)return{ok:false,erro:"API erro "+code+": "+body.substring(0,300)};
  try{var j=JSON.parse(body);var txt=j.content&&j.content[0]?j.content[0].text:"";txt=txt.replace(/```json|```/g,"").trim();var resultado=JSON.parse(txt);if(resultado.peso_kg<1000||resultado.peso_kg>150000){resultado.confianca="baixa";resultado.obs=(resultado.obs||"")+" Peso fora da faixa esperada.";}return{ok:true,resultado:resultado};}
  catch(e){return{ok:false,erro:"Erro ao interpretar resposta da IA: "+e.message};}
}

function lerPlaca(frame){
  if(!ANTHROPIC_KEY)return{ok:false,erro:"ANTHROPIC_KEY não configurada"};
  if(!frame||!frame.base64)return{ok:false,erro:"Nenhuma imagem enviada"};
  var prompt="Leia a placa do veículo na imagem.\nRetorne APENAS JSON puro, sem texto adicional:\n{\"placa\": \"ABC1D23\", \"confianca\": \"alta\", \"obs\": \"\"}\n\nREGRAS:\n- Formato Mercosul: 3 letras + 1 número + 1 letra + 2 números (ex: ABC1D23)\n- Formato antigo: 3 letras + 4 números (ex: ABC1234)\n- Se não conseguir ler, retorne placa: null e confianca: baixa\n- Retorne apenas a placa, sem hífen ou espaço";
  var payload={model:MODELO_IA,max_tokens:128,messages:[{role:"user",content:[_blocoIA(frame),{type:"text",text:prompt}]}]};
  var resp;
  try{resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify(payload),muteHttpExceptions:true});}
  catch(e){return{ok:false,erro:"Erro de rede: "+e.message};}
  if(resp.getResponseCode()!==200)return{ok:false,erro:"API erro "+resp.getResponseCode()};
  try{var j=JSON.parse(resp.getContentText());var txt=j.content&&j.content[0]?j.content[0].text.replace(/```json|```/g,"").trim():"{}";return{ok:true,resultado:JSON.parse(txt)};}
  catch(e){return{ok:false,erro:"Erro ao interpretar resposta: "+e.message};}
}

function lerDocumento(frame, tipo){
  if(!ANTHROPIC_KEY)return{ok:false,erro:"ANTHROPIC_KEY não configurada"};
  if(!frame||!frame.base64)return{ok:false,erro:"Nenhuma imagem enviada"};
  var _e=_tamIA(frame,"Arquivo");if(_e)return{ok:false,erro:_e};
  var prompt;
  if(String(tipo||"").toUpperCase()==="CNH"){
    // Prompt específico para CNH (Carteira Nacional de Habilitação)
    prompt="Analise esta CNH brasileira (Carteira Nacional de Habilitacao) e extraia SOMENTE dois dados do titular.\nRetorne APENAS JSON puro:\n{\"motorista\": \"NOME COMPLETO\", \"cpf\": \"000.000.000-00\", \"confianca\": \"alta\", \"obs\": \"\"}\n\nREGRAS IMPORTANTES:\n- motorista = valor do campo \"NOME E SOBRENOME\" (o titular da CNH), em MAIUSCULAS. NUNCA use os nomes do campo \"FILIACAO\" (pai/mae). Leia o nome EXATAMENTE como esta escrito, letra por letra — NAO substitua um nome incomum por um nome comum e NAO invente/adivinhe. Confira tambem contra a linha MRZ no rodape (ex.: 'RONIE<<ALVES<DE<PAIVA' = RONIE ALVES DE PAIVA). Se o nome estiver ilegivel ou borrado, retorne null em vez de chutar.\n- cpf = campo \"CPF\", formato 000.000.000-00 (11 digitos). NAO confundir com \"Nº REGISTRO\" (11 digitos, geralmente em vermelho) nem com \"DOC. IDENTIDADE / RG\".\n- Leia o CPF DIGITO A DIGITO com muita atencao, sem trocar numeros parecidos (9 com 0, 1 com 7, 5 com 6, 3 com 8). O CPF possui DIGITOS VERIFICADORES: os 2 ultimos numeros validam os 9 primeiros pelo algoritmo padrao de CPF. Antes de responder, confira mentalmente se o CPF lido e valido; se nao fechar, releia os digitos com cuidado ate obter um CPF valido.\n- Nao extraia nenhum outro campo. Retorne null para o que nao encontrar. Nao invente dados.";
  }else{
    prompt="Analise este documento de transporte agrícola (Nota Fiscal, CT-e, CRLV, Romaneio ou similar).\nExtraia as informações disponíveis e retorne APENAS JSON puro:\n{\"placa\": \"ABC1D23\", \"motorista\": \"NOME COMPLETO\", \"cpf\": \"000.000.000-00\", \"municipio\": \"Nome da cidade\", \"estado\": \"UF\", \"produto\": \"Soja\", \"peso_kg\": 25000, \"numero_doc\": \"000001\", \"emitente\": \"Nome da empresa\", \"confianca\": \"alta\", \"obs\": \"\"}\n\nREGRAS:\n- Retorne null para campos não encontrados\n- Nome do motorista em MAIÚSCULAS\n- PLACA: a placa brasileira tem 7 caracteres — padrao Mercosul (3 letras + 1 numero + 1 letra + 2 numeros, ex. RCA2J70) ou antigo (3 letras + 4 numeros, ex. ABC1234). Leia EXATAMENTE o campo rotulado PLACA. NUNCA confunda a placa com: numero do MOTOR, RENAVAM, CHASSI, CODIGO DE SEGURANCA DO CLA, numero do CRV, ou POTENCIA/CILINDRADA (ex. 510CV). Ex.: se o campo PLACA mostra RCA2J70, a placa e RCA2J70 (NAO invente algo como RO82510 juntando motor com potencia).\n- Se for um CRLV (documento do veiculo): a placa vem do campo PLACA e o municipio/estado vem do campo LOCAL, formato 'CIDADE UF'. O municipio e o NOME DA CIDADE (a parte ANTES da sigla de 2 letras), NUNCA o nome do estado. Leia o nome da cidade com ATENCAO letra a letra: muitas comecam com SAO, SANTA, SANTO ou RIO — nao troque uma pela outra; preserve apostrofos (D'). Ex.: LOCAL 'SAO JOAO D'ALIANCA GO' -> municipio \"Sao Joao d'Alianca\", estado 'GO' (NAO leia 'RIO JOAO O ALIANCA'). Ex.: LOCAL 'CABECEIRAS GO' -> municipio 'Cabeceiras', estado 'GO' (municipio NAO e 'Goias'). Nao invente palavras nem troque letras.\n- Em NF/CT-e: municipio = cidade de origem ou destino do transporte\n- Estado: sempre a sigla de 2 letras (ex: GO, DF, MT)\n- Produto: nome genérico (Soja, Milho, etc)\n- Peso em kg como número inteiro\n- Não invente dados — null se não encontrar";
  }
  var payload={model:MODELO_IA,max_tokens:512,messages:[{role:"user",content:[_blocoIA(frame),{type:"text",text:prompt}]}]};
  var resp;
  try{resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify(payload),muteHttpExceptions:true});}
  catch(e){return{ok:false,erro:"Erro de rede: "+e.message};}
  if(resp.getResponseCode()!==200)return{ok:false,erro:"API erro "+resp.getResponseCode()+": "+resp.getContentText().substring(0,300)};
  try{var j=JSON.parse(resp.getContentText());var txt=j.content&&j.content[0]?j.content[0].text.replace(/```json|```/g,"").trim():"{}";return{ok:true,resultado:JSON.parse(txt)};}
  catch(e){return{ok:false,erro:"Erro ao interpretar resposta: "+e.message};}
}

// Teste de IA chamável pelo app (Diagnóstico → Testar IA)
function testarIAapi(){
  if(!ANTHROPIC_KEY) return {ok:false, erro:'ANTHROPIC_KEY não configurada'};
  try{
    var resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify({model:MODELO_IA,max_tokens:16,messages:[{role:"user",content:"Responda: OK"}]}),muteHttpExceptions:true});
    var code=resp.getResponseCode();
    if(code===200) return {ok:true, modelo:MODELO_IA};
    return {ok:false, codigo:code, erro:'API '+code+': '+resp.getContentText().substring(0,160)};
  }catch(e){ return {ok:false, erro:e.message}; }
}

// Aviso tolerante: usa o alerta da planilha; se rodar pelo editor (sem UI), cai no log
function _aviso(msg){ try{ SpreadsheetApp.getUi().alert(msg); }catch(e){ Logger.log(msg); } }
// Lê o documento da transportadora (CNPJ + razão social) — prompt focado
function lerTransportadora(frame){
  if(!ANTHROPIC_KEY)return{ok:false,erro:"ANTHROPIC_KEY não configurada"};
  if(!frame||!frame.base64)return{ok:false,erro:"Nenhuma imagem enviada"};
  var _e=_tamIA(frame,"Arquivo");if(_e)return{ok:false,erro:_e};
  var prompt="Analise este documento de uma transportadora (cartão CNPJ, comprovante de inscrição, CT-e ou nota de serviço de transporte).\nExtraia os dados da TRANSPORTADORA e retorne APENAS JSON puro:\n{\"cnpj\": \"00.000.000/0000-00\", \"razao_social\": \"RAZAO SOCIAL\", \"confianca\": \"alta\", \"obs\": \"\"}\n\nREGRAS:\n- Retorne null para campos não encontrados\n- CNPJ com pontuação (00.000.000/0000-00)\n- Razão social em MAIÚSCULAS, sem abreviar\n- Se houver mais de um CNPJ, use o da TRANSPORTADORA (prestadora do transporte), não o do destinatário/remetente\n- Não invente dados";
  var payload={model:MODELO_IA,max_tokens:300,messages:[{role:"user",content:[_blocoIA(frame),{type:"text",text:prompt}]}]};
  var resp;
  try{resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify(payload),muteHttpExceptions:true});}
  catch(e){return{ok:false,erro:"Erro de rede: "+e.message};}
  if(resp.getResponseCode()!==200)return{ok:false,erro:"API erro "+resp.getResponseCode()+": "+resp.getContentText().substring(0,300)};
  try{var j=JSON.parse(resp.getContentText());var txt=j.content&&j.content[0]?j.content[0].text.replace(/```json|```/g,"").trim():"{}";return{ok:true,resultado:JSON.parse(txt)};}
  catch(e){return{ok:false,erro:"Erro ao interpretar resposta: "+e.message};}
}

function testeIA(){
  if(!ANTHROPIC_KEY){_aviso("❌ Configure ANTHROPIC_KEY nas Propriedades do Script primeiro.");return;}
  var resp;
  try{resp=UrlFetchApp.fetch(ANTHROPIC_URL,{method:"post",headers:{"x-api-key":ANTHROPIC_KEY,"anthropic-version":"2023-06-01","content-type":"application/json"},payload:JSON.stringify({model:MODELO_IA,max_tokens:64,messages:[{role:"user",content:"Responda só: OK"}]}),muteHttpExceptions:true,followRedirects:true,validateHttpsCertificates:true});}
  catch(e){_aviso("❌ Erro de rede ao chamar a API: "+e.message);return;}
  var code=resp.getResponseCode();var body=resp.getContentText();
  if(code!==200){_aviso("❌ API respondeu código "+code+":\n"+body.substring(0,300));return;}
  try{var j=JSON.parse(body);var txt=j.content&&j.content[0]?j.content[0].text:"sem resposta";_aviso("✅ IA conectada! Resposta: "+txt);}
  catch(e){_aviso("❌ Erro ao interpretar resposta: "+e.message+"\nBody: "+body.substring(0,200));}
}
