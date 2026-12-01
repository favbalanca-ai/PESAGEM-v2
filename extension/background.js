// FAV NFA - Background Service Worker v7.21 (chave de acesso lida do proprio PDF: numero, nome final e XML automaticos)
const GAS_URL = 'https://script.google.com/macros/s/AKfycbwphW8C1gHcsb1YKPAGmqGib0bJnecr7ItfEFDuvP-eGw2TJzMbhgnngriG9Bjx_uB7/exec';

function tratarMensagem(msg, sendResponse) {
  if (msg.action === 'INICIAR_NFA') {
    const dados = msg.dados;
    chrome.tabs.query({}, (abas) => {
      const antigas = (abas || []).filter(t => t.url && t.url.includes('sefaz.go.gov.br'));
      const idsAntigos = antigas.map(t => t.id);
      const abrir = () => {
        chrome.storage.local.set({ nfa_pendente: dados }, () => {
          chrome.tabs.create({
            url: 'https://nfw.sefaz.go.gov.br/nfw/view/TelaInicialNFA.jsf'
          }, (tab) => {
            const obj = {};
            obj['nfa_aba_' + tab.id] = dados;
            obj['nfa_nova_' + tab.id] = true; // emissão nova → limpar parada na 1ª injeção
            chrome.storage.local.set(obj, () => {
              console.log('[FAV BG] INICIAR_NFA + dados salvos p/ aba', tab.id);
              sendResponse({ ok: true, tabId: tab.id });
            });
          });
        });
      };
      if (idsAntigos.length) chrome.tabs.remove(idsAntigos, abrir);
      else abrir();
    });
    return true;
  }
  if (msg.action === 'GET_NFA_PENDENTE') {
    chrome.storage.local.get('nfa_pendente', (data) => sendResponse(data.nfa_pendente || null));
    return true;
  }
  // PDF escolhido à mão no painel: passa pela mesma leitura da chave do automático
  if (msg.action === 'PROCESSAR_PDF_NFA') {
    if (_registrandoAgora) { sendResponse({ ok: false, erro: 'já tem um registro em andamento — espere terminar' }); return true; }
    _registrandoAgora = true;
    registrarNota(msg.pdf_base64, msg.dados_nfa, msg.numero_nfa || '')
      .then(sendResponse).catch(e => sendResponse({ erro: e.message }))
      .finally(() => { _registrandoAgora = false; });
    return true;
  }
  // Notas registradas cujo XML ainda não foi arquivado (o painel busca sozinho)
  if (msg.action === 'XML_PENDENTES') {
    lerFilaXML().then(f => sendResponse({ ok: true, fila: f.map(x => ({
      numero: x.numero, chave: x.chave, ts: x.ts || 0, tentativas: x.tentativas || 0,
      ultima: x.ultima || 0, erro: x.erro || '' })) })).catch(() => sendResponse({ ok: true, fila: [] }));
    return true;
  }
  // XML escolhido à mão pela pessoa (saída quando o automático não dá)
  if (msg.action === 'ANEXAR_XML') {
    (async () => {
      // o número vem do próprio arquivo (<nNF>); o digitado é só reserva
      const x = dadosDoXML(msg.texto);
      const numero = x.numero || String(msg.numero || '').replace(/\D/g, '');
      if (!numero) { sendResponse({ ok: false, erro: 'o arquivo não traz o número da nota — não parece um XML de NF-e' }); return; }
      const d = await chrome.storage.local.get('nfa_pendente');
      const naFila = (await lerFilaXML()).find(i => i.numero === numero);
      /* Só os dados da PRÓPRIA nota dizem em que pasta ela vai. Para qualquer
         outra, vai só a sessão e o servidor acha a pesagem pelo número. */
      const pend = naFila ? { dados: naFila.dados, daNota: true }
                          : { dados: msg.dados || d.nfa_pendente || {}, daNota: false };
      await mandarXMLaoDrive(numero, x.chave || '', pend, msg.texto);
      sendResponse({ ok: true, numero: numero });
    })().catch(e => sendResponse({ ok: false, erro: e.message }));
    return true;
  }
  // XML da nota: abre a consulta pela chave, clica em "Baixar XML" e arquiva
  if (msg.action === 'BAIXAR_XML_NFA') {
    baixarXMLdaNota(msg).then(sendResponse).catch(e => sendResponse({ ok: false, erro: e.message }));
    return true;
  }
  // Registro guardado + o número digitado pela pessoa
  if (msg.action === 'REGISTRAR_COM_NUMERO') {
    registrarComNumeroInformado(msg.numero).then(sendResponse).catch(e => sendResponse({ ok: false, erro: e.message }));
    return true;
  }
  // Nova tentativa do registro que ficou pendente, pedida pelo painel
  if (msg.action === 'REENVIAR_REGISTRO') {
    reenviarRegistroPendente().then(sendResponse).catch(e => sendResponse({ ok: false, erro: e.message }));
    return true;
  }
  if (msg.action === 'TEM_REGISTRO_PENDENTE') {
    chrome.storage.local.get(_REG_PEND, (d) => sendResponse({ ok: true, pendente: !!d[_REG_PEND] }));
    return true;
  }
  if (msg.action === 'LIMPAR_NFA') {
    chrome.storage.local.remove(['nfa_pendente', 'nfa_concluida']);
    sendResponse({ ok: true });
    return true;
  }
  if (msg.action === 'GET_NFA_CONCLUIDA') {
    chrome.storage.local.get('nfa_concluida', (data) => sendResponse(data.nfa_concluida || null));
    return true;
  }
  if (msg.action === 'PING') {
    sendResponse({ ok: true, ext: 'FAV-NFA', version: '7.21' });
    return true;
  }
  return false;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => tratarMensagem(msg, sendResponse));
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => tratarMensagem(msg, sendResponse));

function obterDados(tabId, cb) {
  const chave = 'nfa_aba_' + tabId;
  chrome.storage.local.get([chave, 'nfa_pendente'], (data) => {
    cb(data[chave] || data.nfa_pendente || null);
  });
}

// Quantas vezes já recarregamos cada aba por página de erro da SEFAZ (evita laço)
const _recargasPorAba = new Map();

function injetarComDados(tabId, tentativa) {
  tentativa = tentativa || 1;
  obterDados(tabId, (dados) => {
    if (!dados) { console.log('[FAV BG] Sem dados para aba', tabId, '- não injeta'); return; }
    chrome.storage.local.get('nfa_nova_' + tabId, (marca) => {
      const ehNova = !!marca['nfa_nova_' + tabId];
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        func: (d, limpar) => {
          window.__FAV_NFA_DADOS__ = d;
          if (limpar) {
            window.__FAV_NFA_PARAR__ = false;
            try { sessionStorage.removeItem('fav_nfa_parar'); } catch(e){}
            try { sessionStorage.removeItem('fav_nfa_log'); } catch(e){} // log zera a cada emissão nova
            try { sessionStorage.removeItem('fav_nfa_add_tent'); } catch(e){} // contador do Adicionar também
          }
        },
        args: [dados, ehNova]
      }).then(() => {
        if (ehNova) chrome.storage.local.remove('nfa_nova_' + tabId);
        return chrome.scripting.executeScript({ target: { tabId: tabId }, files: ['content.js'] });
      }).then(() => {
        _recargasPorAba.delete(tabId);   // carregou bem: zera o contador de recargas
        console.log('[FAV BG] injetado na aba', tabId, ehNova ? '(emissão nova - parada limpa)' : '');
      }).catch(err => {
        const msg = String(err && err.message || err);
        // Dois casos bem diferentes:
        // 1) "showing error page" — a página da SEFAZ NÃO carregou (site fora do ar,
        //    conexão instável). Insistir na injeção não adianta: o certo é recarregar
        //    a aba (até 2x) e deixar o onUpdated injetar de novo.
        // 2) "was removed"/"No frame with" — a SEFAZ recarregou no meio da injeção;
        //    aí sim vale re-tentar em ~1,2s.
        const paginaComErro = /showing error page|chrome-error|cannot be scripted/i.test(msg);
        const corrida = !paginaComErro && /Frame with ID|No frame with|was removed|No tab with id/i.test(msg);
        if (corrida && tentativa < 3) {
          console.log('[FAV BG] Injeção interrompida por reload (tentativa ' + tentativa + ') — re-tentando...');
          setTimeout(() => {
            chrome.tabs.get(tabId, (tab) => {
              if (chrome.runtime.lastError || !tab || !tab.url) return; // aba fechou — desiste
              if (tab.url.includes('sefaz.go.gov.br')) injetarComDados(tabId, tentativa + 1);
            });
          }, 1200);
          return;
        }
        if (paginaComErro) {
          const n = _recargasPorAba.get(tabId) || 0;
          if (n < 2) {
            _recargasPorAba.set(tabId, n + 1);
            console.log('[FAV BG] A página da SEFAZ não carregou — recarregando a aba (' + (n + 1) + '/2)...');
            setTimeout(() => {
              chrome.tabs.get(tabId, (tab) => {
                if (chrome.runtime.lastError || !tab || !tab.url) return;
                if (tab.url.includes('sefaz.go.gov.br')) chrome.tabs.reload(tabId);
              });
            }, 2500);
          } else {
            console.log('[FAV BG] A página da SEFAZ segue fora do ar. Recarregue a aba (F5) quando o site voltar — a automação continua sozinha.');
          }
          return;
        }
        console.error('[FAV BG] Falha ao injetar:', err);
      });
    });
  });
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete' || !tab.url) return;
  if (tab.url.includes('nfw.sefaz.go.gov.br') || tab.url.includes('sistemas.sefaz.go.gov.br')) {
    injetarComDados(tabId);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.remove(['nfa_aba_' + tabId, 'nfa_nova_' + tabId]);
  _recargasPorAba.delete(tabId);
});

// ═══════════════════════════════════════════════════════════════════════════
// CAPTURA AUTOMÁTICA DO PDF BAIXADO
// Quando o operador clica "Enviar Nota", a SEFAZ baixa o PDF na pasta Downloads.
// Aqui pegamos esse arquivo e mandamos para o backend, que salva renomeado no
// Drive (EMITENTE/ANO/MÊS · NFA-<nº>-<DESTINATÁRIO>-<data>.pdf), grava na aba
// NFAs_Emitidas e avisa o destinatário. Sem isso, a nota saía e o app não sabia.
// ═══════════════════════════════════════════════════════════════════════════
function ehPDF(item) {
  const mime = String(item.mime || '').toLowerCase();
  const nome = String(item.filename || '');
  const url  = String(item.url || '');
  return /pdf/.test(mime) || /\.pdf$/i.test(nome) ||
         /\.pdf(\?|$)|pdf=|imprimir|impressao|danfe|relatorio|documento/i.test(url);
}
/* ── Nome e lugar do PDF da nota ───────────────────────────────────────────
   O arquivo pedido é AAAA.MM.DD.PRODUTO.NUMERO.pdf, dentro de uma pasta
   escolhida no popup. Duas limitações do Chrome mandam no desenho:
   1) a extensão só grava DENTRO de Downloads — "pasta" é uma subpasta de lá,
      nada de C:\... ou de uma pasta do Drive;
   2) o nome é decidido no instante do download. O número da nota está DENTRO
      do PDF (na chave de acesso), então o download fica alguns segundos
      esperando a leitura e o arquivo já nasce com o nome final. Se a leitura
      não vier a tempo, nasce com um nome provisório e é regravado depois —
      o caminho antigo, que continua como reserva. */
const CFG_PADRAO = { cfg_pasta_nfa: 'NFA', cfg_manter_local: true };
async function lerCfg() {
  const d = await chrome.storage.local.get(Object.keys(CFG_PADRAO));
  return {
    pasta: (d.cfg_pasta_nfa != null ? d.cfg_pasta_nfa : CFG_PADRAO.cfg_pasta_nfa),
    manter: (d.cfg_manter_local != null ? d.cfg_manter_local : CFG_PADRAO.cfg_manter_local)
  };
}
function _limparPedaco(v, tamanho) {
  return String(v || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')   // tira acento
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, tamanho || 24);
}
function _pastaLimpa(p) {
  return String(p || '').split('/').map(x => _limparPedaco(x, 40)).filter(Boolean).join('/');
}
// AAAA.MM.DD vindo da data do transporte (dd/MM/aaaa); sem ela, a de hoje
function _dataArquivo(dados) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String((dados && dados.data_transporte) || ''));
  if (m) return m[3] + '.' + m[2] + '.' + m[1];
  const d = new Date();
  return d.getFullYear() + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + ('0' + d.getDate()).slice(-2);
}
function _produtoArquivo(dados) {
  const p = (dados && dados.produtos && dados.produtos[0]) || {};
  // o grupo ("SOJA") diz mais num nome de arquivo que o nome inteiro do SEFAZ
  return _limparPedaco(p.grupo || p.produto || 'PRODUTO', 18) || 'PRODUTO';
}
function nomeFinalNFA(dados, numero_nfa) {
  return [_dataArquivo(dados), _produtoArquivo(dados), _limparPedaco(numero_nfa, 24) || 'SEM-NUMERO']
    .join('.') + '.pdf';
}
function nomeLocalNFA(dados) {
  // provisório: ainda não se sabe o número da nota
  return [_dataArquivo(dados), _produtoArquivo(dados), 'AGUARDANDO-NUMERO'].join('.') + '.pdf';
}
/* ═══════════════════════════════════════════════════════════════════════════
   A CHAVE DE ACESSO, LIDA DO PRÓPRIO PDF
   A DANFE que a SEFAZ baixa traz impressa a chave de 44 dígitos. Ela resolve
   de uma vez o que antes dependia de três buscas frágeis:
   - o NÚMERO da nota está dentro dela (dígitos 26 a 34), e o último dígito é
     verificador — leitura errada não passa;
   - PDF sem chave válida não é a nota (a tela do formulário também vira PDF
     e já foi parar no Drive como se fosse);
   - com a chave o XML sai direto da consulta, sem procurar a nota em tela
     nenhuma.
   O texto do PDF vem comprimido (Flate); DecompressionStream abre sem
   biblioteca. Conferido numa nota real: iText/JasperReports, fonte Type1.
   ═══════════════════════════════════════════════════════════════════════════ */
function chaveValida(c) {
  c = String(c || '');
  if (!/^\d{44}$/.test(c)) return false;
  if (c.slice(20, 22) !== '55') return false;                 // NFA é NF-e modelo 55
  const mes = +c.slice(4, 6);
  if (mes < 1 || mes > 12) return false;
  let soma = 0, peso = 2;
  for (let i = 42; i >= 0; i--) { soma += (+c[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  let dv = 11 - (soma % 11);
  if (dv >= 10) dv = 0;
  return dv === +c[43];
}
function numeroDaChave(c) { return String(parseInt(String(c).slice(25, 34), 10)); }
function _bytesDeB64(b64) {
  const bin = atob(String(b64 || ''));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
function _latin1(u) {
  let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
  return s;
}
async function _inflar(u) {
  const ds = new DecompressionStream('deflate');
  const w = ds.writable.getWriter();
  w.write(u).catch(() => {}); w.close().catch(() => {});
  /* Depois do fim dos dados ainda vem a quebra de linha que antecede o
     "endstream"; o descompressor reclama desse resto. Fica-se com o que já
     saiu — o conteúdo está inteiro. */
  const r = ds.readable.getReader(), partes = [];
  let n = 0;
  try { for (;;) { const { done, value } = await r.read(); if (done) break; partes.push(value); n += value.length; } }
  catch (e) { if (!n) throw e; }
  const o = new Uint8Array(n);
  let k = 0;
  for (const p of partes) { o.set(p, k); k += p.length; }
  return o;
}
// Os pedaços de texto de uma página, na ordem em que foram escritos
function _textosDoConteudo(txt) {
  return (txt.match(/\((?:\\.|[^\\)])*\)/g) || []).map(x => x.slice(1, -1));
}
function _chaveNosTextos(pedacos) {
  // 1) como a DANFE imprime: onze grupos de 4 (ou os 44 seguidos)
  const junto = pedacos.join('\n');
  const re = /(?:\d{4}[ \n]){10}\d{4}|\d{44}/g;
  let m;
  while ((m = re.exec(junto))) { const c = m[0].replace(/\D/g, ''); if (chaveValida(c)) return c; }
  // 2) dígitos picados de outro jeito: junta pedaços vizinhos só de números e
  //    procura uma janela de 44 que feche o dígito verificador
  let corrida = '';
  const tentar = () => {
    for (let i = 0; i + 44 <= corrida.length; i++) { const c = corrida.substr(i, 44); if (chaveValida(c)) return c; }
    return '';
  };
  for (const p of pedacos) {
    const t = p.replace(/\s/g, '');
    if (t && /^\d+$/.test(t)) { corrida += t; continue; }
    if (!t) continue;
    const a = tentar(); if (a) return a;
    corrida = '';
  }
  return tentar();
}
/* Devolve { chave, numero, legivel }.
   legivel=true e chave vazia: o PDF tem texto e não tem chave — não é a nota.
   legivel=false: não deu para ler texto nenhum (PDF de outro feitio); aí vale
   o caminho antigo, do número lido na tela. */
async function notaDoPDF(b64) {
  const d = _bytesDeB64(b64);
  const bin = _latin1(d);
  if (bin.slice(0, 5) !== '%PDF-') return { chave: '', numero: '', legivel: false };
  const pedacos = [];
  let pos = 0;
  for (;;) {
    const i = bin.indexOf('stream', pos);
    if (i < 0) break;
    let ini = i + 6;
    if (bin[ini] === '\r') ini++;
    if (bin[ini] === '\n') ini++;
    const fim = bin.indexOf('endstream', ini);
    if (fim < 0) break;
    pos = fim + 9;
    let txt = '';
    try { txt = _latin1(await _inflar(d.subarray(ini, fim))); }
    catch (e) { txt = bin.slice(ini, fim); }          // conteúdo sem compressão
    if (txt.indexOf('BT') < 0) continue;              // não é texto de página
    const ps = _textosDoConteudo(txt);
    for (let k = 0; k < ps.length; k++) pedacos.push(ps[k]);
  }
  const chave = _chaveNosTextos(pedacos);
  return { chave: chave, numero: chave ? numeroDaChave(chave) : '',
           legivel: pedacos.join('').replace(/\s/g, '').length >= 40 };
}
/* Uma leitura por download, repartida entre quem dá o nome ao arquivo e quem
   registra a nota. Sem isso seriam dois pedidos do mesmo PDF à SEFAZ. */
const _leituras = new Map();
function lerNotaDoDownload(item) {
  if (_leituras.has(item.id)) return _leituras.get(item.id);
  const p = (async () => {
    const b64 = await lerPDFbase64(item.url);
    if (!b64) return null;
    let nota = { chave: '', numero: '', legivel: false };
    try { nota = await notaDoPDF(b64); } catch (e) { console.log('[FAV BG] leitura da chave falhou:', e); }
    return { b64: b64, chave: nota.chave, numero: nota.numero, legivel: nota.legivel };
  })();
  _leituras.set(item.id, p);
  setTimeout(() => _leituras.delete(item.id), 5 * 60000);
  return p;
}
function _comPrazo(promessa, ms) {
  return Promise.race([promessa, new Promise(r => setTimeout(() => r(null), ms))]);
}

// Dá o nome ao arquivo na pasta Downloads enquanto há uma NFA em andamento
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  /* O XML vem ANTES da regra dos data: abaixo de propósito: a página da nota
     monta o XML no próprio navegador e baixa por um data:, sem pedir nada ao
     servidor. É dali que sai tanto o nome quanto o conteúdo que vai ao Drive. */
  if (ehXML(item)) { tratarXMLbaixado(item, suggest); return true; }
  // O PDF final é gravado por nós com o nome já pronto (vem de um data:);
  // mexer nele aqui desfaria o trabalho.
  if (/^data:/i.test(String(item.url || ''))) { suggest(); return; }
  chrome.storage.local.get(['nfa_pendente', 'cfg_pasta_nfa'], async (d) => {
    if (!(d.nfa_pendente && ehPDF(item))) { suggest(); return; }
    const pasta = _pastaLimpa(d.cfg_pasta_nfa != null ? d.cfg_pasta_nfa : CFG_PADRAO.cfg_pasta_nfa);
    let nome = nomeLocalNFA(d.nfa_pendente);
    /* O download espera aqui até 6 segundos pela leitura da chave. Chegando,
       o arquivo nasce com o nome final e não há mais o que regravar. */
    try {
      const nota = await _comPrazo(lerNotaDoDownload(item), 6000);
      if (nota && nota.numero) nome = nomeFinalNFA(d.nfa_pendente, nota.numero);
    } catch (e) {}
    // overwrite: é sempre o mesmo arquivo da mesma nota. Com uniquify virava
    // "AGUARDANDO-NUMERO (6).pdf", e aí dava para anexar à mão o PDF errado
    // de uma emissão antiga.
    try { suggest({ filename: (pasta ? pasta + '/' : '') + nome, conflictAction: 'overwrite' }); }
    catch (e) { console.log('[FAV BG] o Chrome não aceitou o nome sugerido:', e); }
  });
  return true; // resposta assíncrona
});

/* ═══════════════════════════════════════════════════════════════════════════
   XML DA NOTA
   O PDF é a representação; o XML é o documento fiscal. Na SEFAZ ele está em
   outro site (nfeweb), na consulta completa pela chave de acesso de 44
   dígitos. O botão "Baixar XML" de lá não chama o servidor: a página monta o
   arquivo no próprio navegador e baixa por um data: URL. Isso é bom para nós —
   o endereço do download JÁ CARREGA o conteúdo, então dá para renomear o
   arquivo e mandar o XML para o Drive sem baixar nada duas vezes.
   ═══════════════════════════════════════════════════════════════════════════ */
const _XML_PEND = 'nfa_xml_pendente';   // { numero, chave, dados, ts }
const URL_CONSULTA_XML = 'https://nfeweb.sefaz.go.gov.br/nfeweb/sites/nfe/consulta-completa-interna?chaveAcesso=';

/* ── Fila do XML ───────────────────────────────────────────────────────────
   Nota registrada com chave entra aqui; XML arquivado sai. É o que deixa a
   busca do XML ser automática sem depender de a SEFAZ estar no ar na hora:
   o que ficou para trás é retomado na próxima vez que o painel abrir. Cada
   item guarda só o que o servidor precisa para achar a pasta da pesagem. */
const _XML_FILA = 'nfa_xml_fila';
function _dadosMinimos(d) {
  d = d || {};
  return {
    sessao: d.sessao || d.token || '', ticket_id: d.ticket_id || '', contrato_id: d.contrato_id || '',
    data_transporte: d.data_transporte || '', placa: d.placa || '',
    produtos: (d.produtos || []).slice(0, 1).map(p => ({ grupo: p.grupo || '', produto: p.produto || '' }))
  };
}
async function lerFilaXML() {
  const d = await chrome.storage.local.get(_XML_FILA);
  return Array.isArray(d[_XML_FILA]) ? d[_XML_FILA] : [];
}
async function enfileirarXML(numero, chave, dados) {
  numero = String(numero || '').replace(/\D/g, '');
  if (!numero || !chaveValida(chave)) return false;
  const fila = (await lerFilaXML()).filter(x => x.numero !== numero);
  fila.push({ numero: numero, chave: chave, dados: _dadosMinimos(dados), ts: Date.now(), tentativas: 0, ultima: 0, erro: '' });
  while (fila.length > 40) fila.shift();
  await chrome.storage.local.set({ [_XML_FILA]: fila });
  return true;
}
/* Fecha uma tentativa de XML: acerta a fila e avisa o painel. Todo fim de
   caminho passa por aqui, para a fila nunca ficar dizendo uma coisa e a tela
   outra. */
async function fimXML(numero, ok, extra) {
  try { await chrome.storage.local.remove(_XML_PEND); } catch (e) {}
  try {
    let fila = await lerFilaXML();
    if (ok) fila = fila.filter(x => x.numero !== String(numero));
    else fila.forEach(x => { if (x.numero === String(numero)) {
      x.tentativas = (x.tentativas || 0) + 1; x.ultima = Date.now(); x.erro = String((extra && extra.erro) || '').slice(0, 160);
    } });
    await chrome.storage.local.set({ [_XML_FILA]: fila });
  } catch (e) {}
  avisarAbasSefaz(Object.assign({ action: 'XML_RESULTADO', ok: !!ok, numero: String(numero) }, extra || {}));
}
// Número e chave que o próprio XML declara
function dadosDoXML(texto) {
  const t = String(texto || '');
  const n = /<nNF>\s*(\d+)\s*<\/nNF>/i.exec(t);
  const c = /<chNFe>\s*(\d{44})\s*<\/chNFe>/i.exec(t) || /\bId\s*=\s*["']NFe(\d{44})["']/i.exec(t);
  return { numero: n ? String(parseInt(n[1], 10)) : '', chave: c ? c[1] : '' };
}

function ehXML(item) {
  const mime = String(item.mime || '').toLowerCase();
  const nome = String(item.filename || '');
  const url  = String(item.url || '');
  return /xml/.test(mime) || /\.xml$/i.test(nome) || /^data:[^,]*xml/i.test(url);
}
function nomeFinalXML(dados, numero_nfa) {
  return nomeFinalNFA(dados, numero_nfa).replace(/\.pdf$/i, '.xml');
}
// Conteúdo do XML a partir do próprio endereço do download (data:...)
function xmlDoDataURL(url) {
  const u = String(url || '');
  const virg = u.indexOf(',');
  if (!/^data:/i.test(u) || virg < 0) return '';
  const cabecalho = u.slice(0, virg), corpo = u.slice(virg + 1);
  try {
    if (/;base64/i.test(cabecalho)) return corpo;
    // data: sem base64 vem com percent-encoding; o Drive quer base64
    const txt = decodeURIComponent(corpo);
    const bytes = new TextEncoder().encode(txt);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(bin);
  } catch (e) { return ''; }
}
function tratarXMLbaixado(item, suggest) {
  chrome.storage.local.get([_XML_PEND, 'cfg_pasta_nfa'], (d) => {
    const p = d[_XML_PEND];
    if (!p) { suggest(); return; }                 // XML que não é nosso: não mexer
    const pasta = _pastaLimpa(d.cfg_pasta_nfa != null ? d.cfg_pasta_nfa : CFG_PADRAO.cfg_pasta_nfa);
    const nome = nomeFinalXML(p.dados, p.numero);
    // overwrite e não uniquify: um XML por nota, sem "(1).xml" acumulando
    suggest({ filename: (pasta ? pasta + '/' : '') + nome, conflictAction: 'overwrite' });
    /* Aqui só se renomeia. Quem manda o conteúdo ao Drive é o grampo na
       página: o endereço deste download não dá para reler depois. */
  });
}
/* Confere se o que veio é mesmo o XML da nota e manda ao Drive.
   Sem conferir, uma tela de sessão expirada (HTML) subiria como se fosse a
   nota — foi o que já aconteceu com o PDF do formulário. */
function textoParaBase64(txt) {
  const bytes = new TextEncoder().encode(String(txt || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(bin);
}
async function mandarXMLaoDrive(numero, chave, pend, texto) {
  const amostra = String(texto || '').slice(0, 120).replace(/\s+/g, ' ');
  if (!/<\s*(nfeProc|NFe|procEventoNFe)\b/i.test(String(texto || ''))) {
    await fimXML(numero, false, {
      erro: (/^\s*</.test(texto || '') ? 'veio uma página em vez do XML' : 'o arquivo não parece um XML de NF-e') +
            ' (' + String(texto || '').length + ' caracteres: "' + amostra + '")' });
    return;
  }
  /* O arquivo tem de ser DESTA nota. A consulta abre pela chave, então o
     engano é raro — mas XML de outra nota arquivado com este número ficaria
     errado para sempre, e ninguém abre XML para conferir. */
  const doXML = dadosDoXML(texto);
  if ((chave && doXML.chave && doXML.chave !== chave) ||
      (!doXML.chave && doXML.numero && doXML.numero !== String(parseInt(numero, 10)))) {
    await fimXML(numero, false, { erro: 'o XML que veio é de outra nota (nº ' + (doXML.numero || '?') + ')' });
    return;
  }
  const d = (pend && pend.dados) || {};
  /* Ticket, contrato, data e placa só vão quando os dados são DESTA nota.
     Em lote (🧾 XMLs da consulta) os dados à mão são os da emissão aberta na
     aba, de outra nota: mandá-los punha o XML na pasta da pesagem errada.
     Sem eles o servidor acha a pesagem pelo número, na aba NFAs_Emitidas. */
  const meus = !!(pend && pend.daNota);
  const prod = ((d.produtos || [])[0]) || {};
  try {
    const resp = await postGAS({
      action: 'arquivarXMLnfa',
      token: d.sessao || '',
      numero_nfa: numero, chave: chave || doXML.chave || '', base64: textoParaBase64(texto),
      ticket_id: meus ? (d.ticket_id || '') : '', contrato: meus ? (d.contrato_id || '') : '',
      data: meus ? (d.data_transporte || '') : '', placa: meus ? (d.placa || '') : '',
      produto: meus ? (prod.grupo || prod.produto || '') : ''
    });
    await fimXML(numero, !!(resp && resp.ok), { url: (resp && resp.url) || '', erro: (resp && resp.erro) || '' });
  } catch (e) {
    await fimXML(numero, false, { erro: 'li o XML, mas o servidor não respondeu: ' + e.message });
  }
}
/* Procura o botão "Baixar XML" e clica UMA vez (duas geram "(1).xml").
   Devolve também o que estava na tela quando desistiu — é o que permite dizer
   "a SEFAZ respondeu 503" em vez de um "não deu" sem explicação. */
/* Grampo no mundo da PÁGINA (world:'MAIN').
   O botão "Baixar XML" monta o arquivo no navegador e manda baixar. O endereço
   desse download NÃO serve para ler o conteúdo depois: ele é descartável
   (blob:) ou nem chega inteiro ao gancho de download — foi por isso que todas
   as tentativas davam "baixei, mas não consegui ler". A saída é pegar o
   conteúdo no momento em que a página o cria, ali dentro, antes de virar
   arquivo. Daí o grampo em createObjectURL e no clique de link. */
function grampearXML(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId: tabId }, world: 'MAIN',
    func: () => {
      if (window.__FAV_XML_GRAMPO__) return true;
      window.__FAV_XML_GRAMPO__ = true;
      window.__FAV_XML_URL__ = '';
      try {
        const criar = URL.createObjectURL;
        URL.createObjectURL = function (b) {
          const u = criar.apply(URL, arguments);
          try { window.__FAV_XML_URL__ = u; } catch (e) {}
          return u;
        };
      } catch (e) {}
      try {
        const clicar = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
          try { if (this.href && /^(blob|data):/i.test(this.href)) window.__FAV_XML_URL__ = this.href; } catch (e) {}
          return clicar.apply(this, arguments);
        };
      } catch (e) {}
      return true;
    }
  }).then(() => true).catch(() => false);
}
/* Lê o que o grampo pegou. Roda no mundo da página porque um blob: só pode ser
   lido por quem o criou. */
function colherXML(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId: tabId }, world: 'MAIN',
    func: async () => {
      const u = window.__FAV_XML_URL__;
      if (!u) return { pronto: false };
      try {
        const r = await fetch(u);
        const txt = await r.text();
        return { pronto: true, txt: txt, tam: txt.length };
      } catch (e) { return { pronto: false, erro: String(e && e.message || e) }; }
    }
  }).then(res => (res && res[0] && res[0].result) || { pronto: false })
    .catch(e => ({ pronto: false, erro: String(e && e.message || e) }));
}
function olharPaginaXML(tabId) {
  return chrome.scripting.executeScript({
    target: { tabId: tabId },
    func: () => {
      const txt = (document.body && document.body.innerText || '').slice(0, 400);
      if (window.__FAV_XML_CLICADO__) return { estado: 'ja-clicado', txt: txt };
      const b = document.querySelector('button.download-nfe-xml');
      if (b) { window.__FAV_XML_CLICADO__ = true; b.click(); return { estado: 'clicado', txt: txt }; }
      if (/503|servi(ç|c)o indispon|indisponível|temporariamente|erro interno|gateway/i.test(txt))
        return { estado: 'fora-do-ar', txt: txt };
      if (/n(ã|a)o (foi )?encontrad|inexistente|inv(á|a)lid/i.test(txt))
        return { estado: 'nao-achou', txt: txt };
      return { estado: 'esperando', txt: txt };
    }
  }).then(res => (res && res[0] && res[0].result) || { estado: 'sem-resposta', txt: '' })
    .catch(e => ({ estado: 'erro', txt: String(e && e.message || e) }));
}
/* Espera a página da nota e clica. Quando a SEFAZ está fora do ar (503), não
   adianta insistir no mesmo HTML: recarrega a aba e tenta de novo. */
async function clicarBaixarXML(tabId, aoAndar, antesDeClicar) {
  let recargas = 0;
  for (let n = 0; n < 30; n++) {
    // o grampo tem de estar posto ANTES do clique, senão o conteúdo escapa
    if (antesDeClicar) { try { await antesDeClicar(); } catch (e) {} }
    const r = await olharPaginaXML(tabId);
    if (r.estado === 'clicado' || r.estado === 'ja-clicado') return { ok: true };
    if (r.estado === 'nao-achou') return { ok: false, erro: 'a SEFAZ não achou essa chave de acesso' };
    /* Página que nem carregou (site fora, conexão caída) não é página
       esperando: insistir em olhar o mesmo nada custava 20 segundos para no
       fim dizer que faltava o botão. Recarregar é o que pode resolver. */
    if (r.estado === 'erro' && /showing error page|cannot be scripted|chrome-error/i.test(r.txt || '')) {
      if (recargas >= 2) return { ok: false, erro: 'a página do NFeWeb não carregou (site fora do ar ou sem internet)' };
      recargas++;
      if (aoAndar) aoAndar('a página não carregou — recarregando (' + recargas + '/2)');
      try { await chrome.tabs.reload(tabId); } catch (e) {}
      await new Promise(r2 => setTimeout(r2, 3000));
      continue;
    }
    if (r.estado === 'fora-do-ar') {
      if (recargas >= 2) return { ok: false, erro: 'a SEFAZ respondeu que está indisponível (503) — tente daqui a pouco' };
      recargas++;
      if (aoAndar) aoAndar('SEFAZ fora do ar — recarregando (' + recargas + '/2)');
      try { await chrome.tabs.reload(tabId); } catch (e) {}
      await new Promise(r2 => setTimeout(r2, 3000));
      continue;
    }
    if (n === 8 && aoAndar) aoAndar('ainda esperando a página da nota abrir');
    await new Promise(r2 => setTimeout(r2, 700));
  }
  return { ok: false, erro: 'a página da nota não mostrou o botão "Baixar XML"' };
}
/* Responde JÁ e faz o trabalho depois.
   Antes, a resposta só saía no fim — e o fim podia demorar 20 segundos entre
   abrir a aba, esperar a página e clicar. Mensagem de extensão não foi feita
   para esperar tudo isso: quem perguntou recebia vazio ("sem resposta") sem
   nenhuma pista do que tinha acontecido. Agora o andamento vai pelo
   XML_RESULTADO, que o painel já escuta. */
function baixarXMLdaNota(msg) {
  const chave = String((msg && msg.chave) || '').replace(/\D/g, '');
  const numero = String((msg && msg.numero) || '').replace(/\D/g, '');
  if (chave.length !== 44) return Promise.resolve({ ok: false, erro: 'chave de acesso com ' + chave.length + ' dígitos (precisa de 44)' });
  if (!numero) return Promise.resolve({ ok: false, erro: 'sem o número da nota' });
  /* Um XML por vez: o renomeador do Chrome e o grampo da página guardam uma
     nota só. Dois pedidos juntos (duas abas com o painel aberto) trocariam
     os arquivos entre si. */
  if (_xmlOcupado) return Promise.resolve({ ok: false, ocupado: true, erro: 'já há um XML sendo baixado — espere terminar' });
  _xmlOcupado = true;
  (async () => {
    try {
      // nota que está na fila: valem os dados guardados no registro DELA
      const naFila = (await lerFilaXML()).find(x => x.numero === numero && x.chave === chave);
      if (naFila) await trabalharXML(numero, chave, naFila.dados, true);
      else await trabalharXML(numero, chave, (msg && msg.dados) || null, false);
    } finally { _xmlOcupado = false; }
  })();
  return Promise.resolve({ ok: true, iniciado: true, numero: numero });
}
let _xmlOcupado = false;
function _passoXML(numero, texto) {
  avisarAbasSefaz({ action: 'XML_ANDAMENTO', numero: numero, passo: texto });
}
async function trabalharXML(numero, chave, dadosMsg, daNota) {
  let tab = null;
  try {
    const store = await chrome.storage.local.get('nfa_pendente');
    const dados = dadosMsg || store.nfa_pendente || {};
    await chrome.storage.local.set({ [_XML_PEND]: { numero, chave, dados, daNota: !!daNota, ts: Date.now() } });

    _passoXML(numero, 'abrindo a nota no NFeWeb');
    tab = await chrome.tabs.create({ url: URL_CONSULTA_XML + chave, active: false });

    const r = await clicarBaixarXML(tab.id, (t) => _passoXML(numero, t), () => grampearXML(tab.id));
    if (!r.ok) { await fimXML(numero, false, { erro: r.erro }); return; }
    _passoXML(numero, 'lendo o XML');
    // O arquivo também cai em Downloads (renomeado pelo onDeterminingFilename),
    // mas quem manda o conteúdo ao Drive é o grampo: o endereço do download não
    // dá para reler.
    let colhido = { pronto: false };
    for (let i = 0; i < 20 && !colhido.pronto; i++) {
      await new Promise(r2 => setTimeout(r2, 400));
      colhido = await colherXML(tab.id);
    }
    if (!colhido.pronto) {
      await fimXML(numero, false, {
        erro: 'o arquivo baixou, mas não consegui ler o conteúdo na página' +
              (colhido.erro ? ' (' + colhido.erro + ')' : '') + ' — use "📎 Anexar arquivos da nota"' });
      return;
    }
    await mandarXMLaoDrive(numero, chave, (await chrome.storage.local.get(_XML_PEND))[_XML_PEND], colhido.txt);
  } catch (e) {
    await fimXML(numero, false, { erro: e.message });
  } finally {
    if (tab) setTimeout(() => { try { chrome.tabs.remove(tab.id, () => chrome.runtime.lastError); } catch (e) {} }, 4000);
  }
}

const _downloadsVistos = new Set();
chrome.downloads.onCreated.addListener((item) => capturarPDFbaixado(item));
chrome.downloads.onChanged.addListener((delta) => {
  if (delta && delta.state && delta.state.current === 'complete') {
    chrome.downloads.search({ id: delta.id }, (its) => { if (its && its[0]) capturarPDFbaixado(its[0]); });
  }
});

function arrayBufferParaBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(bin);
}
// blob: só pode ser lido pela aba que o criou — peça ao content script de lá
function lerPDFpelaAba(url) {
  return new Promise((resolve) => {
    chrome.tabs.query({ url: ['https://nfw.sefaz.go.gov.br/*', 'https://sistemas.sefaz.go.gov.br/*'] }, (abas) => {
      const aba = (abas || [])[0];
      if (!aba) return resolve(null);
      try {
        chrome.tabs.sendMessage(aba.id, { action: 'FETCH_PDF', url }, (r) => {
          if (chrome.runtime.lastError) return resolve(null);
          resolve(r && r.ok ? r.b64 : null);
        });
      } catch (e) { resolve(null); }
    });
  });
}
async function lerPDFbase64(url) {
  if (/^blob:/i.test(url)) return await lerPDFpelaAba(url);
  try {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) return await lerPDFpelaAba(url);
    const buf = await r.arrayBuffer();
    const cab = String.fromCharCode.apply(null, new Uint8Array(buf.slice(0, 5)));
    if (cab !== '%PDF-') return await lerPDFpelaAba(url);
    return arrayBufferParaBase64(buf);
  } catch (e) { return await lerPDFpelaAba(url); }
}
// Pergunta à aba da SEFAZ qual número aparece na tela depois de enviar a nota
function numeroNFAnaAba() {
  return new Promise((resolve) => {
    chrome.tabs.query({ url: ['https://nfw.sefaz.go.gov.br/*', 'https://sistemas.sefaz.go.gov.br/*'] }, (abas) => {
      const aba = (abas || [])[0];
      if (!aba) return resolve('');
      try {
        chrome.tabs.sendMessage(aba.id, { action: 'NUMERO_NFA_NA_TELA' }, (r) => {
          if (chrome.runtime.lastError) return resolve('');
          resolve((r && r.numero) || '');
        });
      } catch (e) { resolve(''); }
    });
  });
}
function avisarAbasSefaz(msg) {
  chrome.tabs.query({ url: ['https://nfw.sefaz.go.gov.br/*', 'https://sistemas.sefaz.go.gov.br/*'] }, (abas) => {
    (abas || []).forEach((t) => { try { chrome.tabs.sendMessage(t.id, msg, () => chrome.runtime.lastError); } catch (e) {} });
  });
}
async function capturarPDFbaixado(item) {
  try {
    if (!item || !item.url || _downloadsVistos.has(item.id)) return;
    if (!ehPDF(item)) return;
    // o registro manual pode estar em curso: dois ao mesmo tempo davam duas
    // mensagens contrárias na tela, uma de erro e uma de sucesso
    if (_registrandoAgora) { console.log('[FAV BG] já há um registro em andamento — ignorando este PDF'); return; }
    const store = await chrome.storage.local.get('nfa_pendente');
    const dados = store.nfa_pendente;
    if (!dados) return;                       // nenhuma emissão em andamento
    _downloadsVistos.add(item.id);
    _registrandoAgora = true;
    console.log('[FAV BG] PDF baixado detectado — registrando NFA...', item.url);
    const lido = await lerNotaDoDownload(item);
    const b64 = lido && lido.b64;
    if (!b64) {
      console.log('[FAV BG] não consegui ler o PDF baixado — use o botão de anexar no painel');
      avisarAbasSefaz({ action: 'NFA_FALHOU', erro: 'não consegui ler o PDF baixado' });
      return;
    }
    if (lido.numero) console.log('[FAV BG] chave de acesso lida do PDF — nota nº', lido.numero);
    /* O número vem da chave impressa no PDF. A tela da SEFAZ fica de reserva,
       só para o PDF que não deu para ler. */
    const data = await registrarNota(b64, dados, numeroNFAnaAba, lido);
    if (data && data.sem_chave) {
      console.log('[FAV BG] o PDF baixado não tem chave de acesso — não é a nota');
      avisarAbasSefaz({ action: 'NFA_SEM_NUMERO', sem_chave: true, erro: data.erro, bytes: b64.length });
      return;
    }
    if (data && data.sem_numero) {
      /* Sem número não se registra nada. Quase sempre quer dizer que o arquivo
         baixado não é a nota: a própria tela do formulário da SEFAZ também vira
         PDF, e já foi parar no Drive como se fosse a nota. A emissão continua
         pendente para o painel pedir o número ou o arquivo certo. */
      console.log('[FAV BG] registro recusado por falta de número:', data.erro);
      avisarAbasSefaz({ action: 'NFA_SEM_NUMERO', erro: data.erro, bytes: b64.length });
      return;
    }
    if (data && data.ok) {
      console.log('[FAV BG] NFA registrada automaticamente: nº', data.numero_nfa);
      const nomeFinal = await regravarComNumero(item, b64, dados, data.numero_nfa);
      avisarAbasSefaz({ action: 'NFA_REGISTRADA', numero_nfa: data.numero_nfa, arquivo: nomeFinal,
        drive_url: data.drive_url, pasta_url: data.pasta_url, placa: dados.placa, chave: data.chave || '' });
    } else {
      avisarAbasSefaz({ action: 'NFA_FALHOU', erro: (data && data.erro) || 'o servidor recusou' });
    }
  } catch (e) {
    console.error('[FAV BG] captura do PDF falhou:', e);
    avisarAbasSefaz({ action: 'NFA_FALHOU', erro: e.message, pendente: true });
  } finally {
    _registrandoAgora = false;
  }
}

/* ── Por que dava "Failed to fetch" ────────────────────────────────────────
   O envio ia com Content-Type: application/json. Para o navegador, isso NÃO é
   uma requisição simples: ele manda antes um OPTIONS (preflight) para pedir
   licença. O Apps Script não responde a OPTIONS, o preflight morre e o fetch
   devolve exatamente "Failed to fetch" — sempre, não só às vezes.
   O app (index.html) nunca passou por isso porque sempre usou text/plain, que
   é requisição simples e vai direto. Agora a extensão faz igual, e o manifest
   ganhou host_permissions do script.google.com, que tira a extensão da regra
   de CORS de vez.
   Também: o Apps Script engasga de vez em quando, e uma falha dessas
   descartava a nota emitida. Agora tenta de novo e, se não for, guarda o
   registro como pendente para uma nova tentativa. */
const _REG_PEND = 'nfa_registro_pendente';
/* Um registro por vez. O automático (PDF baixado) e o manual (número digitado)
   corriam juntos e apareciam na tela no mesmo segundo: "não registrei, falta o
   número" e "nota registrada". Os dois eram verdade — de execuções diferentes. */
let _registrandoAgora = false;
async function postGAS(payload, tentativas) {
  tentativas = tentativas || 3;
  const espera = [0, 1500, 4000];
  let ultimo = '';
  for (let i = 0; i < tentativas; i++) {
    if (espera[i]) await new Promise(r => setTimeout(r, espera[i]));
    try {
      const resp = await fetch(GAS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },   // simples: sem preflight
        body: JSON.stringify(payload)
      });
      const txt = await resp.text();
      if (!resp.ok) { ultimo = 'HTTP ' + resp.status + ' — ' + txt.slice(0, 120); continue; }
      try { return JSON.parse(txt); }
      catch (e) { ultimo = 'resposta não é JSON: ' + txt.slice(0, 120); continue; }
    } catch (e) {
      ultimo = e.message || String(e);
      console.log('[FAV BG] tentativa ' + (i + 1) + '/' + tentativas + ' falhou:', GAS_URL, ultimo);
    }
  }
  throw new Error(ultimo || 'sem resposta do servidor');
}
// Nova tentativa do registro que ficou pendente (chamada pelo painel)
async function reenviarRegistroPendente() {
  const st = await chrome.storage.local.get(_REG_PEND);
  const pend = st[_REG_PEND];
  if (!pend) return { ok: false, erro: 'não há registro pendente' };
  try {
    const data = await postGAS(pend);
    if (data && data.ok) {
      await chrome.storage.local.remove(_REG_PEND);
      chrome.storage.local.remove('nfa_pendente');
      chrome.storage.local.set({ nfa_concluida: data });
      if (pend.chave) await enfileirarXML(data.numero_nfa, pend.chave, pend);
      avisarAbasSefaz({ action: 'NFA_REGISTRADA', numero_nfa: data.numero_nfa,
        drive_url: data.drive_url, pasta_url: data.pasta_url, placa: pend.placa, chave: pend.chave || '' });
    }
    return data;
  } catch (e) { return { ok: false, erro: e.message }; }
}
/* Troca o arquivo provisório pelo definitivo, agora que o número da nota
   existe. Não dá para renomear um download já concluído, então o PDF é
   gravado de novo (a partir do próprio conteúdo, sem baixar nada de volta) e
   o provisório é apagado. Quem preferir não guardar cópia local desmarca no
   popup e aí só o provisório é apagado. */
function _downloadAtual(id) {
  return new Promise(r => { try { chrome.downloads.search({ id: id }, (its) => r((its && its[0]) || null)); } catch (e) { r(null); } });
}
// Só dá para apagar o arquivo de um download que já terminou
async function _esperarDownloadPronto(id, ms) {
  const fim = Date.now() + (ms || 10000);
  for (;;) {
    const it = await _downloadAtual(id);
    if (!it || it.state !== 'in_progress' || Date.now() > fim) return it;
    await new Promise(r => setTimeout(r, 400));
  }
}
async function regravarComNumero(item, b64, dados, numero_nfa) {
  const cfg = await lerCfg();
  const apagarProvisorio = () => {
    try {
      chrome.downloads.removeFile(item.id, () => chrome.runtime.lastError);
      chrome.downloads.erase({ id: item.id }, () => chrome.runtime.lastError);
    } catch (e) { console.log('[FAV BG] não consegui limpar o Downloads:', e); }
  };
  const pasta = _pastaLimpa(cfg.pasta);
  const nome = (pasta ? pasta + '/' : '') + nomeFinalNFA(dados, numero_nfa);
  /* O caso de sempre agora: a chave foi lida a tempo e o arquivo JÁ nasceu com
     o nome final. Pergunta-se ao Chrome como o arquivo se chama (e não a uma
     variável daqui, que some quando o service worker dorme): se já é o nome
     final, não há nada a regravar. */
  const atual = await _esperarDownloadPronto(item.id, 10000);
  const base = String((atual && atual.filename) || '').split(/[\\/]/).pop();
  if (base && base === nomeFinalNFA(dados, numero_nfa)) {
    if (!cfg.manter) { apagarProvisorio(); return null; }
    console.log('[FAV BG] NFA já nasceu com o nome final:', nome);
    return nome;
  }
  if (!cfg.manter) { apagarProvisorio(); return null; }
  try {
    await new Promise((resolve, reject) => {
      chrome.downloads.download({
        url: 'data:application/pdf;base64,' + b64,
        filename: nome, conflictAction: 'uniquify', saveAs: false
      }, (id) => (chrome.runtime.lastError ? reject(new Error(chrome.runtime.lastError.message)) : resolve(id)));
    });
    console.log('[FAV BG] NFA guardada como', nome);
    apagarProvisorio();
    return nome;
  } catch (e) {
    // Falhou a regravação: melhor ficar com o provisório do que sem nada
    console.log('[FAV BG] não consegui regravar com o número da nota:', e.message);
    return null;
  }
}
/* Registro de uma nota a partir do PDF — o mesmo caminho para o PDF baixado
   sozinho e para o escolhido à mão no painel.
   numeroReserva: o número lido na tela (texto, ou função que o busca); só é
   usado quando o PDF não deu para ler. */
async function registrarNota(b64, dados, numeroReserva, lido) {
  if (!dados) return { ok: false, erro: 'sem os dados da NFA — emita pelo app para registrar' };
  let nota = lido;
  if (!nota) { try { nota = await notaDoPDF(b64); } catch (e) { nota = null; } }
  nota = nota || { chave: '', numero: '', legivel: false };
  let numero = nota.numero || '';
  if (!numero && nota.legivel) {
    /* PDF com texto e sem chave de acesso não é a DANFE. Nada vai ao servidor;
       o envio fica guardado para o caso de a pessoa garantir que é a nota e
       informar o número (🔢). */
    try { await chrome.storage.local.set({ [_REG_PEND]: montarPayloadNFA({ pdf_base64: b64, dados_nfa: dados }) }); } catch (_) {}
    return { ok: false, sem_numero: true, sem_chave: true,
      erro: 'Este PDF não tem chave de acesso — não parece ser a nota (a tela do formulário da SEFAZ também vira PDF).' };
  }
  if (!numero) {
    try { numero = typeof numeroReserva === 'function' ? await numeroReserva() : String(numeroReserva || ''); }
    catch (e) { numero = ''; }
  }
  const data = await processarPDF({ pdf_base64: b64, dados_nfa: dados, numero_nfa: numero, chave: nota.chave });
  if (data && data.ok && nota.chave) {
    try { await enfileirarXML(data.numero_nfa || numero, nota.chave, dados); } catch (e) {}
  }
  if (data) data.chave = nota.chave || '';
  return data;
}
function montarPayloadNFA(msg) {
  const { pdf_base64, pdf_url, dados_nfa } = msg;
  return {
    action: 'processarNFA', pdf_base64, pdf_url,
    token: dados_nfa.sessao || '',         // sessão de quem abriu a emissão no app
    numero_nfa: msg.numero_nfa || '',      // tirado da chave de acesso (ou lido na tela)
    chave: msg.chave || '',                // chave de acesso lida do PDF
    ticket_id: dados_nfa.ticket_id, contrato_id: dados_nfa.contrato_id,
    // placa e data → a nota é arquivada também na pasta da placa, junto das fotos
    placa: dados_nfa.placa, data_transporte: dados_nfa.data_transporte,
    emitente: dados_nfa.emitente, emitente_nome: dados_nfa.emitente_nome,
    destinatario_nome: dados_nfa.destinatario_nome,
    destinatario_email: dados_nfa.destinatario_email,
    destinatario_whatsapp: dados_nfa.destinatario_whatsapp,
    data_emissao: new Date().toISOString(), produtos: dados_nfa.produtos
  };
}
async function processarPDF(msg) {
  const payload = montarPayloadNFA(msg);
  let data;
  try {
    data = await postGAS(payload);
  } catch (e) {
    // Guarda para tentar de novo: a nota já foi emitida na SEFAZ, perder o
    // registro significa a nota existir e o app não saber.
    try { await chrome.storage.local.set({ [_REG_PEND]: payload }); } catch (_) {}
    throw e;
  }
  if (data.sem_numero) {
    // Guarda o envio inteiro: o painel só vai acrescentar o número e reenviar,
    // sem precisar ler o PDF de novo (que nem sempre dá para reler).
    try { await chrome.storage.local.set({ [_REG_PEND]: payload }); } catch (_) {}
    return data;
  }
  if (data.ok) {
    chrome.storage.local.remove(_REG_PEND);
    chrome.storage.local.remove('nfa_pendente');
    // O app faz polling de GET_NFA_CONCLUIDA para gravar o nº da NFA no ticket.
    // Sem guardar aqui, o app esperava para sempre e a nota nunca era marcada.
    chrome.storage.local.set({ nfa_concluida: data });
  }
  return data;
}
/* Reenvia o registro guardado acrescentando o número que a pessoa digitou.
   É a saída quando nem a tela nem o PDF deram o número. */
async function registrarComNumeroInformado(numero) {
  numero = String(numero || '').replace(/\D/g, '');
  if (!numero) return { ok: false, erro: 'número não informado' };
  if (_registrandoAgora) return { ok: false, erro: 'já tem um registro em andamento — espere terminar' };
  _registrandoAgora = true;
  try { return await _registrarComNumero(numero); } finally { _registrandoAgora = false; }
}
async function _registrarComNumero(numero) {
  const st = await chrome.storage.local.get(_REG_PEND);
  const pend = st[_REG_PEND];
  if (!pend) return { ok: false, erro: 'não há registro guardado — use "📎 Anexar arquivos da nota"' };
  pend.numero_nfa = numero;
  try {
    const data = await postGAS(pend);
    if (data && data.ok) {
      chrome.storage.local.remove(_REG_PEND);
      chrome.storage.local.remove('nfa_pendente');
      chrome.storage.local.set({ nfa_concluida: data });
      avisarAbasSefaz({ action: 'NFA_REGISTRADA', numero_nfa: data.numero_nfa,
        drive_url: data.drive_url, pasta_url: data.pasta_url, placa: pend.placa });
    }
    return data;
  } catch (e) { return { ok: false, erro: e.message }; }
}
