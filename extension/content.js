// FAV NFA - Content Script v7.21 (XML buscado sozinho pela chave lida do PDF; um botao so para anexar)
if (window.__FAV_NFA_LOADED__) {
  console.log('[FAV NFA] content.js já carregado — ignorando segunda injeção');
} else {
  window.__FAV_NFA_LOADED__ = true;

const DELAY = 900;

// ─── LOG PERSISTENTE (sobrevive aos reloads da SEFAZ; botão 📋 Copiar log) ────
function logFAV() {
  const args = [...arguments];
  console.log.apply(console, ['[FAV NFA]'].concat(args));
  try {
    const ts = new Date().toLocaleTimeString('pt-BR');
    const linha = ts + '  ' + args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ').replace(/<[^>]+>/g, ' ').trim();
    const log = JSON.parse(sessionStorage.getItem('fav_nfa_log') || '[]');
    log.push(linha);
    while (log.length > 800) log.shift();
    sessionStorage.setItem('fav_nfa_log', JSON.stringify(log));
  } catch (e) {}
}

function wait(ms) {
  return new Promise((resolve, reject) => {
    if (window.__FAV_NFA_PARAR__) return reject(new Error('PARADO_PELO_USUARIO'));
    if (window.__FAV_NFA_PULAR__) { window.__FAV_NFA_PULAR__ = false; return resolve(); } // ⏭️ pular campo
    setTimeout(() => {
      if (window.__FAV_NFA_PARAR__) return reject(new Error('PARADO_PELO_USUARIO'));
      resolve();
    }, ms);
  });
}

function aguardarElemento(seletores, timeout = 15000) {
  const lista = Array.isArray(seletores) ? seletores : [seletores];
  return new Promise((resolve, reject) => {
    const inicio = Date.now();
    const check = () => {
      for (const sel of lista) {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return resolve(el);
      }
      if (Date.now() - inicio > timeout) return reject(new Error('Timeout: ' + lista[0]));
      setTimeout(check, 300);
    };
    check();
  });
}

async function preencherInput(seletores, valor) {
  const lista = Array.isArray(seletores) ? seletores : [seletores];
  let el = null;
  for (const sel of lista) { el = document.querySelector(sel); if (el) break; }
  if (!el) throw new Error('Campo não encontrado: ' + lista[0]);
  el.focus(); el.value = valor;
  ['input','change','keyup'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
  await wait(200);
}

function _estaVisivel(el) {
  if (!el) return false;
  const st = window.getComputedStyle(el);
  if (st.display === 'none' || st.visibility === 'hidden') return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}
async function clicarBotao(textos) {
  const lista = Array.isArray(textos) ? textos : [textos];
  const todos = Array.from(document.querySelectorAll('input[type=submit],input[type=button],button,a.btn,a[class*=button],a[id]'));
  for (const texto of lista) {
    const alvo = texto.toLowerCase();
    const btn = todos.find(b => {
      const txt = (b.textContent || '').trim().toLowerCase();
      const val = (b.value || '').trim().toLowerCase();
      const id  = (b.id || '').toLowerCase();
      return txt.includes(alvo) || val.includes(alvo) || id.includes(alvo.replace(/\s+/g,''));
    });
    // offsetParent não serve para elemento em container position:fixed (lá ele
    // é sempre null); o retângulo diz melhor se o botão está mesmo na tela
    if (btn && _estaVisivel(btn)) { btn.click(); await wait(DELAY * 2); return; }
  }
  throw new Error('Botão não encontrado: ' + lista[0]);
}

async function clicarPorId(trechoId) {
  const btn = Array.from(document.querySelectorAll('input,button,a')).find(b =>
    b.id && b.id.toLowerCase().includes(trechoId.toLowerCase()) && b.offsetParent !== null);
  if (btn) { btn.click(); await wait(DELAY * 2); return true; }
  return false;
}

function clicarBotaoVisivelPorId(trechoId) {
  const btn = [...document.querySelectorAll('input,button,a')].find(b =>
    b.id && b.id.toLowerCase().includes(trechoId.toLowerCase()) && b.offsetParent !== null);
  if (btn) { btn.click(); return true; }
  return false;
}

// ─── SEQUÊNCIA DE ETAPAS (mostra o fluxo p/ o operador) ───────────────────────
// A etapa corrente é derivada da página atual a cada injeção, então o progresso
// se mantém correto mesmo o content.js recarregando entre as telas do SEFAZ.
const ETAPAS_NFA = ['tipo','emitente','destinatario','transporte','produtos','resumo','registrar'];
const ETAPAS_NOME = {
  tipo:'Tipo de nota', emitente:'Emitente', destinatario:'Destinatário',
  transporte:'Transporte', produtos:'Produtos', resumo:'Resumo / Enviar',
  registrar:'Registrar no app'
};
let _etapaCorrente = null;
function definirEtapa(ch){ if (ETAPAS_NFA.indexOf(ch) >= 0) { _etapaCorrente = ch; if (_overlay) atualizarStatus(_ultimaMsg || '...', _ultimoTipo); } }
function _passosHTML(){
  const idx = ETAPAS_NFA.indexOf(_etapaCorrente);
  return '<div style="margin:2px 0 9px;display:grid;grid-template-columns:1fr 1fr;gap:1px 12px">' +
    ETAPAS_NFA.map(function(c,i){
      var ic  = (idx < 0) ? '⚪' : (i < idx ? '✅' : (i === idx ? '⏳' : '⚪'));
      var cor = (i === idx) ? '#ffffff' : (i < idx ? '#9fe0b6' : '#aebfdd');
      var peso = (i === idx) ? '700' : '400';
      return '<div style="color:'+cor+';font-weight:'+peso+';font-size:11px;white-space:nowrap">'+ic+' '+(i+1)+'. '+ETAPAS_NOME[c]+'</div>';
    }).join('') + '</div>';
}

// ─── OVERLAY + BOTÕES PARAR / CONTINUAR IA ────────────────────────────────────
let _overlay = null;
let _ultimaMsg = '', _ultimoTipo = 'info';
/* Quantidade × valor unitário, como o robô digitou. Serve para conferir com o
   total que a SEFAZ mostra: o preço por tonelada costuma ser dízima
   (R$ 122/saca = 2.033,3333.../t) e sobra um centavo de diferença. Fica no
   log em vez de virar discussão depois. */
function _totalEsperado() {
  try {
    const num = (v) => parseFloat(String(v || '').replace(/\./g, '').replace(',', '.')) || 0;
    const q = num(lerCampo('quantidadeProduto')), v = num(lerCampo('valorUnitarioProduto'));
    if (!q || !v) return '';
    return ' | total esperado R$ ' + (q * v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } catch (e) { return ''; }
}
let _registroPendente = false;   // nota emitida cujo registro no app ainda não foi aceito
/* O painel era REFEITO inteiro a cada mudança de status — innerHTML novo e
   todos os botões recriados, várias vezes por minuto. Além do trabalho à toa,
   um clique do usuário podia cair num botão que acabara de ser substituído.
   Agora ele é montado UMA vez; a cada atualização mudam só a cor, a lista de
   etapas e o texto. */
function _montarPainel() {
  if (_overlay && document.body.contains(_overlay)) return _overlay;
  _overlay = document.createElement('div');
  _overlay.id = 'fav-nfa-overlay';
  _overlay.style.cssText = 'position:fixed;top:12px;right:12px;z-index:99999;background:#1a3a6c;color:white;padding:14px 18px;border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,0.4);font-family:Arial,sans-serif;font-size:13px;min-width:300px;max-width:380px;line-height:1.5;';
  _overlay.innerHTML =
    '<div style="font-weight:bold;margin-bottom:6px">🤖 FAV — Automação NFA</div>' +
    '<div id="fav-passos"></div>' +
    '<div id="fav-status-msg" style="margin-bottom:8px;border-top:1px solid rgba(255,255,255,.25);padding-top:7px"></div>' +
    '<div style="display:flex;gap:6px">' +
    '<button id="fav-btn-parar" style="flex:1;padding:8px;background:#c0392b;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">⛔ PARAR</button>' +
    '<button id="fav-btn-continuar" style="flex:1;padding:8px;background:#1a6c3c;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">▶ Continuar IA</button>' +
    '</div>' +
    '<div style="display:flex;gap:6px;margin-top:6px">' +
    '<button id="fav-btn-pular" style="flex:1;padding:7px;background:#e67e22;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">⏭️ Pular campo</button>' +
    '<button id="fav-btn-log" style="flex:1;padding:7px;background:#546e8f;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">📋 Copiar log</button>' +
    '</div>' +
    /* Depois do "Enviar Nota" não há o que clicar: o PDF é registrado e o XML
       é buscado sozinhos. Este botão é a saída única para quando algo falha —
       aceita o PDF e o XML juntos e lê o número de dentro dos arquivos. */
    '<div style="margin-top:6px">' +
    '<button id="fav-btn-anexar" style="width:100%;padding:8px;background:#0e7c66;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">📎 Anexar arquivos da nota (PDF e XML)</button>' +
    '</div>' +
    '<div style="margin-top:6px"><button id="fav-btn-retentar" style="display:none;width:100%;padding:8px;background:#e67e22;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">↻ Tentar registrar de novo</button></div>' +
    '<div style="margin-top:6px"><button id="fav-btn-numero" style="display:none;width:100%;padding:8px;background:#8e44ad;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🔢 Informar o nº da nota</button></div>' +
    '<div style="margin-top:6px"><button id="fav-btn-xmlpend" style="display:none;width:100%;padding:7px;background:#2c7a7b;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🧾 Buscar XML pendente</button></div>' +
    '<div style="margin-top:6px"><button id="fav-btn-xmls" style="width:100%;padding:7px;background:#4a5568;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:bold;">🧾 XMLs da consulta</button></div>' +
    '<input type="file" id="fav-arq-input" multiple accept="application/pdf,.pdf,text/xml,application/xml,.xml" style="display:none">';
  document.body.appendChild(_overlay);
  const bp = _overlay.querySelector('#fav-btn-parar');
  if (bp) bp.onclick = () => {
    window.__FAV_NFA_PARAR__ = true;
    try { sessionStorage.setItem('fav_nfa_parar', '1'); } catch(e){}
    _overlay.style.background = '#c0392b';
    const m = _overlay.querySelector('#fav-status-msg');
    if (m) m.textContent = '⛔ Pausada. Clique "Continuar IA" para retomar.';
  };
  const bc = _overlay.querySelector('#fav-btn-continuar');
  if (bc) bc.onclick = async () => {
    window.__FAV_NFA_PARAR__ = false;
    try { sessionStorage.removeItem('fav_nfa_parar'); } catch(e){}
    _overlay.style.background = '#1a3a6c';
    const m = _overlay.querySelector('#fav-status-msg');
    if (m) m.textContent = '▶ Retomando...';
    let dados = window.__FAV_NFA_DADOS__;
    if (!dados) { try { dados = await new Promise(r => chrome.runtime.sendMessage({ action: 'GET_NFA_PENDENTE' }, x => r(x||null))); } catch(e){} }
    if (!dados) { if (m) m.textContent = '⚠️ Sem dados da NFA.'; return; }
    await executarUnico(dados); // trava: nunca 2 execuções ao mesmo tempo
  };
  const bpu = _overlay.querySelector('#fav-btn-pular');
  if (bpu) bpu.onclick = () => {
    window.__FAV_NFA_PULAR__ = true;  // faz a espera atual desistir e seguir ao próximo campo
    const m = _overlay.querySelector('#fav-status-msg');
    if (m) m.textContent = '⏭️ Pulando o campo atual...';
  };
  const blog = _overlay.querySelector('#fav-btn-log');
  if (blog) blog.onclick = () => {
    let txt = '';
    try {
      const log = JSON.parse(sessionStorage.getItem('fav_nfa_log') || '[]');
      txt = '=== FAV Automação NFA — LOG (' + log.length + ' linhas · ' + new Date().toLocaleString('pt-BR') + ' · ' + location.href + ') ===\n' + log.join('\n');
    } catch (e) { txt = '(log vazio)'; }
    const feito = () => { blog.textContent = '✓ Copiado!'; setTimeout(() => { blog.textContent = '📋 Copiar log'; }, 1600); };
    const fallback = () => {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta); feito();
      } catch (e) { blog.textContent = '⚠️ Falhou'; setTimeout(() => { blog.textContent = '📋 Copiar log'; }, 1600); }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(feito).catch(fallback);
    else fallback();
  };
  const bret = _overlay.querySelector('#fav-btn-retentar');
  if (bret) bret.onclick = () => {
    bret.textContent = '↻ Tentando...';
    bret.disabled = true;
    logFAV('Nova tentativa de registro (pendente guardado)');
    chrome.runtime.sendMessage({ action: 'REENVIAR_REGISTRO' }, (r) => {
      if (r && r.ok) { _registroPendente = false; return; }   // o background avisa com NFA_REGISTRADA
      bret.textContent = '↻ Tentar registrar de novo';
      bret.disabled = false;
      logFAV('Nova tentativa falhou: ' + ((r && r.erro) || 'sem resposta'));
      const m = _overlay.querySelector('#fav-status-msg');
      if (m) m.innerHTML = '❌ Ainda não consegui registrar: ' + ((r && r.erro) || 'sem resposta') +
        '<div style="font-size:11px;margin-top:5px">Dá para anexar o PDF à mão em <b>📎 Anexar arquivos da nota</b>.</div>';
    });
  };
  /* Saída de emergência: nem a tela nem o PDF deram o número da nota.
     A pessoa lê o número no documento e digita — o envio guardado é reenviado
     com ele. Melhor do que o servidor inventar um "T..." que não existe. */
  const bnum = _overlay.querySelector('#fav-btn-numero');
  if (bnum) bnum.onclick = () => {
    const n = (prompt('Número da nota (só os dígitos, como está no documento):') || '').replace(/\D/g, '');
    if (!n) return;
    bnum.textContent = '🔢 Registrando...';
    bnum.disabled = true;
    logFAV('Registrando com o número informado: ' + n);
    chrome.runtime.sendMessage({ action: 'REGISTRAR_COM_NUMERO', numero: n }, (r) => {
      bnum.textContent = '🔢 Informar o nº da nota';
      bnum.disabled = false;
      if (r && r.ok) { _registroPendente = false; return; }   // o background avisa com NFA_REGISTRADA
      logFAV('Não deu: ' + ((r && r.erro) || 'sem resposta'));
      const m = _overlay.querySelector('#fav-status-msg');
      if (m) m.innerHTML = '❌ ' + ((r && r.erro) || 'sem resposta do servidor') +
        '<div style="font-size:11px;margin-top:5px">Dá para anexar o PDF certo em <b>📎 Anexar arquivos da nota</b>.</div>';
    });
  };
  /* XML que ficou para trás (SEFAZ fora do ar na hora, nota que ainda não
     tinha entrado na consulta). O robô já tenta sozinho; este botão só força
     agora e aparece apenas quando há algo pendente. */
  const bxp = _overlay.querySelector('#fav-btn-xmlpend');
  if (bxp) bxp.onclick = () => { _rodarFilaXML('forcar'); };
  /* XMLs em lote: as notas da PÁGINA ATUAL da consulta. Uma de cada vez,
     porque o renomeador do Chrome trabalha com uma nota por vez — duas em
     paralelo trocariam os nomes entre si. */
  const bxmls = _overlay.querySelector('#fav-btn-xmls');
  if (bxmls) bxmls.onclick = async () => {
    const lista = _notasNaConsulta().filter(x => x.numero && !x.cancelada);
    if (!lista.length) {
      atualizarStatus('⚠️ Nenhuma nota nesta tela. Abra a <b>Consulta NFA</b> e pesquise o período primeiro.', 'aviso');
      return;
    }
    if (!confirm('Baixar o XML de ' + lista.length + ' nota(s) desta página?\n\nUma de cada vez. Se houver mais páginas, vire a página e rode de novo.')) return;
    if (_filaXMLrodando) { atualizarStatus('⏳ Já estou buscando um XML — espere terminar e clique de novo.', 'aviso'); return; }
    _filaXMLrodando = true;   // o lote e a fila não podem pedir XML ao mesmo tempo
    bxmls.disabled = true;
    let ok = 0; const erros = [];
    for (let i = 0; i < lista.length; i++) {
      bxmls.textContent = '🧾 ' + (i + 1) + '/' + lista.length;
      atualizarStatus('🧾 XML ' + (i + 1) + ' de ' + lista.length + ' — nota ' + lista[i].numero + '...', 'info');
      const r = await baixarXMLdaNota(lista[i].numero, lista[i].chave);
      if (r.ok) ok++; else erros.push(lista[i].numero + ': ' + (r.erro || 'não deu'));
      await wait(1500).catch(() => {});
    }
    bxmls.disabled = false; bxmls.textContent = '🧾 XMLs da consulta';
    _filaXMLrodando = false; _atualizarXMLpend();
    atualizarStatus('<b>' + ok + ' de ' + lista.length + ' XML(s) arquivado(s)</b>' +
      (erros.length ? '<div style="font-size:11px;margin-top:5px">Faltaram: ' + erros.slice(0, 4).join(' · ') + '</div>' : ''),
      erros.length ? 'aviso' : 'ok');
  };
  /* Saída única quando o automático não dá: escolher os arquivos em Downloads.
     PDF e XML podem vir juntos. Nada de digitar número — o do PDF sai da chave
     de acesso, o do XML sai do próprio arquivo (<nNF>). */
  const banx = _overlay.querySelector('#fav-btn-anexar');
  const finp = _overlay.querySelector('#fav-arq-input');
  if (banx && finp) {
    banx.onclick = () => finp.click();
    finp.onchange = async () => {
      const arqs = [...(finp.files || [])];
      finp.value = '';
      if (!arqs.length) return;
      const ehPdf = f => /\.pdf$/i.test(f.name) || /pdf/i.test(f.type || '');
      const ehXml = f => /\.xml$/i.test(f.name) || /xml/i.test(f.type || '');
      const pdfs = arqs.filter(ehPdf), xmls = arqs.filter(f => !ehPdf(f) && ehXml(f));
      if (!pdfs.length && !xmls.length) { atualizarStatus('⚠️ Escolha o PDF da nota, o XML, ou os dois.', 'aviso'); return; }
      if (pdfs.length > 1) {
        // cada PDF é registrado com o peso e o ticket da emissão aberta nesta aba
        atualizarStatus('⚠️ Um PDF por vez.<div style="font-size:11px;margin-top:5px">O PDF é registrado com os dados da emissão aberta aqui. XML pode vir vários de uma vez.</div>', 'aviso');
        return;
      }
      banx.disabled = true; banx.textContent = '📎 Enviando...';
      try {
        let okPdf = null;
        if (pdfs.length) {
          const b64 = await lerArquivoBase64(pdfs[0]);
          okPdf = await registrarNFAcomPDF(b64, 'arquivo: ' + pdfs[0].name);
        }
        let okXml = 0; const erros = [];
        for (let i = 0; i < xmls.length; i++) {
          const r = await _anexarXMLarquivo(xmls[i]);
          if (r.ok) okXml++; else erros.push(xmls[i].name + ': ' + (r.erro || 'não deu'));
        }
        if (xmls.length > 1 || erros.length) {
          atualizarStatus('<b>' + okXml + ' de ' + xmls.length + ' XML(s) arquivado(s)</b>' +
            (pdfs.length ? ' · PDF ' + (okPdf ? 'registrado' : 'NÃO registrado') : '') +
            (erros.length ? '<div style="font-size:11px;margin-top:5px">' + erros.slice(0, 3).join('<br>') + '</div>' : ''),
            erros.length || (pdfs.length && !okPdf) ? 'aviso' : 'ok');
        }
        // PDF registrado sem o XML junto: o robô vai buscar o XML sozinho
        if (okPdf) _rodarFilaXML('recem');
      } catch (e) {
        atualizarStatus('❌ Não consegui ler o arquivo: ' + e.message, 'erro');
      } finally {
        banx.disabled = false; banx.textContent = '📎 Anexar arquivos da nota (PDF e XML)';
        _atualizarXMLpend();
      }
    };
  }
  _atualizarXMLpend();
  return _overlay;
}
function atualizarStatus(msg, tipo = 'info') {
  _ultimaMsg = msg; _ultimoTipo = tipo;
  logFAV( typeof msg === 'string' ? msg.replace(/<[^>]+>/g,' ') : msg);
  _montarPainel();
  const cores = { info:'#1a3a6c', ok:'#1a6c3c', erro:'#c0392b', aviso:'#e67e22' };
  _overlay.style.background = cores[tipo] || cores.info;
  const passos = _overlay.querySelector('#fav-passos');
  if (passos) passos.innerHTML = _passosHTML();
  const m = _overlay.querySelector('#fav-status-msg');
  if (m) m.innerHTML = msg;
  // a nota emitida que ainda não foi registrada no app
  const bret = _overlay.querySelector('#fav-btn-retentar');
  if (bret) bret.style.display = _registroPendente ? 'block' : 'none';
  const bnum = _overlay.querySelector('#fav-btn-numero');
  if (bnum) bnum.style.display = _registroPendente ? 'block' : 'none';
  _pintarXMLpend();
}
function removerOverlay() { if (_overlay) { _overlay.remove(); _overlay = null; } }

// ─── REGISTRO DA NOTA EMITIDA ────────────────────────────────────────────────
// Depois que a SEFAZ emite, o PDF precisa ir para o backend (Drive + aba
// NFAs_Emitidas + e-mail/WhatsApp). Sem esta etapa a nota sai no SEFAZ mas o app
// nunca fica sabendo — o ticket segue "Aguardando NFA" para sempre.
function lerArquivoBase64(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => { const s = String(fr.result || ''); res(s.substring(s.indexOf(',') + 1)); };
    fr.onerror = () => rej(new Error('falha ao ler o arquivo'));
    fr.readAsDataURL(file);
  });
}
function bufferParaBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(bin);
}
async function obterDadosNFA() {
  if (window.__FAV_NFA_DADOS__) return window.__FAV_NFA_DADOS__;
  try { return await new Promise(r => chrome.runtime.sendMessage({ action: 'GET_NFA_PENDENTE' }, x => r(x || null))); }
  catch (e) { return null; }
}
/* O número da nota estava saindo como "T"+relógio (T855748, T956080...): o
   servidor tentava achá-lo DENTRO do PDF e nunca achava. Mas ele está escrito
   na tela, na lista de notas emitidas — a linha de cima é a nota recém-feita.
   Lido aqui, vai no registro e o servidor usa esse. */
function _semAcento(t) {
  return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function _numeroNFAnaTela() {
  try {
    // 1) lista de notas emitidas: primeira linha, primeira coluna com 6+ dígitos
    const linhas = [...document.querySelectorAll('table tbody tr')];
    for (const tr of linhas) {
      for (const td of tr.querySelectorAll('td')) {
        const t = (td.textContent || '').trim();
        if (/^\d{6,10}$/.test(t)) return t;
      }
      if (tr.querySelector('td')) break;   // só a primeira linha com dados
    }
    // 2) DANFE/resumo aberto na própria página
    const m = (document.body.innerText || '').match(/N[ºo°]\s*(\d{6,10})/);
    return m ? m[1] : '';
  } catch (e) { return ''; }
}
/* ─── XML DA NOTA ────────────────────────────────────────────────────────────
   O XML mora em outro site da SEFAZ (nfeweb), achado pela CHAVE DE ACESSO de
   44 dígitos. A chave está na tabela da Consulta NFA e na tela de detalhe
   (Visualizar NOTA). Daqui a gente só descobre a chave e passa ao background,
   que abre a consulta, clica uma vez em "Baixar XML" e arquiva. */
let _ultimaNFAnum = '';
function _notasNaConsulta() {
  const notas = [];
  const linhas = [...document.querySelectorAll('table tbody tr')];
  for (const tr of linhas) {
    const cels = [...tr.querySelectorAll('td')].map(td => String(td.textContent || '').replace(/\s/g, ''));
    const chave = cels.find(t => /^\d{44}$/.test(t)) || '';
    if (!chave) continue;
    const numero = cels.find(t => /^\d{6,10}$/.test(t)) || '';
    notas.push({ numero, chave, cancelada: /cancel/i.test(tr.textContent || '') });
  }
  return notas;
}
/* Chave na tela de detalhe. Procurada em elementos inteiros, nunca no texto
   corrido da página: juntando tudo, qualquer sequência de números vizinhos
   formaria 44 dígitos e viraria uma chave inventada. */
function _chaveNaTela() {
  const els = [...document.querySelectorAll('a,span,td,div,input,b,strong,label')];
  for (const el of els) {
    const t = String((el.value != null && el.value !== '' ? el.value : el.textContent) || '').replace(/\s/g, '');
    if (/^\d{44}$/.test(t)) return t;
  }
  return '';
}
function _chaveDaNota(numero) {
  const n = String(numero || '').replace(/\D/g, '');
  const lista = _notasNaConsulta();
  if (n) { const achou = lista.find(x => x.numero === n); if (achou) return achou.chave; }
  const naTela = _chaveNaTela();
  if (naTela) return naTela;
  return lista.length === 1 ? lista[0].chave : '';
}
/* Caminho manual, para quando a chave não está na tabela: marcar a linha da
   nota e clicar em "Visualizar NOTA". A tela de detalhe mostra a Chave de
   Acesso NFE, e é de lá que ela sai. */
async function _chavePeloVisualizarNota(numero) {
  const n = String(numero || '').replace(/\D/g, '');
  if (!n) return '';
  const tr = [...document.querySelectorAll('table tbody tr')].find(linha =>
    [...linha.querySelectorAll('td')].some(td => String(td.textContent || '').replace(/\s/g, '') === n));
  if (!tr) { logFAV('Visualizar NOTA: a nota ' + n + ' não está na tabela desta tela'); return ''; }
  const radio = tr.querySelector('input[type="radio"]');
  if (radio) { radio.click(); await wait(500).catch(() => {}); }
  const bt = [...document.querySelectorAll('button,input[type="submit"],input[type="button"],a')]
    .find(b => /visualizar\s*nota/i.test(_semAcento(String(b.textContent || b.value || ''))));
  if (!bt) { logFAV('Visualizar NOTA: não achei o botão nesta tela'); return ''; }
  logFAV('Abrindo "Visualizar NOTA" da ' + n + ' para pegar a chave...');
  bt.click();
  for (let i = 0; i < 30; i++) {
    await wait(500).catch(() => {});
    const c = _chaveNaTela();
    if (c) { logFAV('Chave de acesso lida na tela de detalhe: ...' + c.slice(-6)); return c; }
  }
  logFAV('Visualizar NOTA: a tela de detalhe não trouxe a chave em 15s');
  return '';
}
/* Espera o background avisar como terminou este XML.
   O ouvinte é armado ANTES de pedir: o robô pode falhar em 1 ou 2 segundos, e
   quem armava depois perdia o aviso e só via "demorou demais" 25 segundos
   mais tarde — mandando a pessoa procurar lentidão onde havia erro. */
let _aguardandoXML = null;
function _esperarXML(numero, ms) {
  return new Promise((resolve) => {
    const fim = setTimeout(() => { _aguardandoXML = null; resolve({ ok: false, erro: 'demorou demais' }); }, ms || 60000);
    _aguardandoXML = { numero: String(numero), pronto: (r) => { clearTimeout(fim); _aguardandoXML = null; resolve(r); } };
  });
}
function _pararEsperaXML() {
  if (_aguardandoXML) _aguardandoXML.pronto({ ok: false, erro: 'cancelado' });
}
/* ─── XML SOZINHO ────────────────────────────────────────────────────────────
   Nota registrada com a chave lida do PDF entra numa fila guardada pelo
   background. Daqui o painel só puxa a fila: logo depois do registro (três
   tentativas, porque a nota leva uns segundos para aparecer na consulta) e de
   novo a cada vez que o painel abre, para o que tiver ficado para trás. */
function _pedirBG(msg) {
  return new Promise((res) => {
    try { chrome.runtime.sendMessage(msg, (x) => { if (chrome.runtime.lastError) return res(null); res(x || null); }); }
    catch (e) { res(null); }
  });
}
const _dorme = (ms) => new Promise(r => setTimeout(r, ms));
let _filaXMLrodando = false, _xmlSilencioso = false, _xmlPendN = 0;
let _ultimaNFA = null;   // { numero, chave, arquivo, pasta_url, placa } — a nota registrada nesta tela
function _pintarXMLpend() {
  const b = _overlay && _overlay.querySelector('#fav-btn-xmlpend');
  if (!b) return;
  b.style.display = _xmlPendN > 0 ? 'block' : 'none';
  b.disabled = _filaXMLrodando;
  b.textContent = _filaXMLrodando ? '🧾 Buscando XML...' : '🧾 Buscar XML pendente (' + _xmlPendN + ')';
}
async function _atualizarXMLpend() {
  const r = await _pedirBG({ action: 'XML_PENDENTES' });
  const fila = (r && r.fila) || [];
  _xmlPendN = fila.length;
  _pintarXMLpend();
  return fila;
}
/* O resumo da nota recém-registrada: uma mensagem só, que vai trocando a
   linha do XML conforme ele anda. */
function _statusNota(xml, erro) {
  const u = _ultimaNFA;
  if (!u) return;
  let lx;
  if (xml === 'ok') lx = '✅ XML arquivado na mesma pasta';
  else if (xml === 'buscando') lx = '⏳ Buscando o XML na SEFAZ...';
  else if (xml === 'pendente') lx = '⚠️ O XML ainda não veio' + (erro ? ' (' + erro + ')' : '') +
    '. Tento de novo sozinho; <b>🧾 Buscar XML pendente</b> força agora.';
  else lx = u.chave ? '⏳ XML na fila...' : '⚠️ Este PDF não trouxe a chave de acesso: para o XML, use <b>🧾 XMLs da consulta</b> ou anexe o arquivo.';
  atualizarStatus('<b>✅ Nota registrada!</b> NFA nº ' + (u.numero || '—') +
    '<div style="font-size:11px;margin-top:5px">✅ PDF na pasta da placa ' + (u.placa || '') + ', junto das fotos e do ticket' +
    (u.pasta_url ? ' · <a href="' + u.pasta_url + '" target="_blank" style="color:#cfe9ff">abrir pasta</a>' : '') +
    (u.arquivo ? '<br>💾 No computador: <b>Downloads/' + u.arquivo + '</b>' : '') +
    '<br>' + lx +
    '<br>No app, use <b>📤 Enviar NFA + Ticket</b> para mandar por e-mail/WhatsApp.</div>',
    xml === 'pendente' || (!xml && !u.chave) ? 'aviso' : 'ok');
}
// modo: 'recem' (acabou de registrar) · 'abrir' (painel abriu) · 'forcar' (botão)
async function _rodarFilaXML(modo) {
  if (_filaXMLrodando) return;
  _filaXMLrodando = true;
  _xmlSilencioso = (modo === 'abrir');
  try {
    let esperas = modo === 'recem' ? [2500, 20000, 45000] : [modo === 'abrir' ? 4000 : 0];
    for (let rod = 0; rod < esperas.length; rod++) {
      await _dorme(esperas[rod]);
      let fila = await _atualizarXMLpend();
      const agora = Date.now();
      const fresco = (x) => agora - (x.ts || 0) < 180000;
      if (modo === 'recem') fila = fila.filter(x => (x.tentativas || 0) < 6);
      if (modo === 'abrir') {
        // não insistir a cada troca de tela: seis tentativas no total e dois
        // minutos entre uma e outra; nota de agora há pouco ganha as três rodadas
        fila = fila.filter(x => (x.tentativas || 0) < 6 && (fresco(x) || agora - (x.ultima || 0) > 120000));
        if (rod === 0 && fila.some(fresco)) esperas = [4000, 20000, 45000];
      }
      if (!fila.length) break;
      let ocupado = false;
      for (const it of fila) {
        const minha = _ultimaNFA && _ultimaNFA.numero === it.numero;
        if (minha) _statusNota('buscando');
        const r = await baixarXMLdaNota(it.numero, it.chave);
        if (r && r.ocupado) { ocupado = true; break; }
        if (!r.ok && minha) _statusNota('pendente', r.erro);
        await _dorme(1500);
      }
      if (ocupado && modo === 'forcar') atualizarStatus('⏳ Já há um XML sendo baixado — espere terminar.', 'aviso');
    }
  } finally {
    _filaXMLrodando = false; _xmlSilencioso = false;
    _atualizarXMLpend();
  }
}
// XML escolhido à mão: o número é o que o próprio arquivo declara
async function _anexarXMLarquivo(f) {
  let texto = '';
  try { texto = await f.text(); } catch (e) { return { ok: false, erro: 'não consegui ler o arquivo' }; }
  const m = /<nNF>\s*(\d+)\s*<\/nNF>/i.exec(texto);
  if (!m) return { ok: false, erro: 'não é um XML de NF-e (sem o número da nota dentro)' };
  const num = String(parseInt(m[1], 10));
  logFAV('XML anexado à mão: nota ' + num + ' (' + f.name + ')');
  const dados = await obterDadosNFA().catch(() => null);
  const espera = _esperarXML(num, 60000);            // armado antes de pedir
  const r = await _pedirBG({ action: 'ANEXAR_XML', numero: num, texto: texto, dados: dados || null });
  if (!r || !r.ok) { _pararEsperaXML(); return { ok: false, erro: (r && r.erro) || 'o robô não respondeu' }; }
  return await espera;
}
async function baixarXMLdaNota(numero, chave) {
  const num = String(numero || '').replace(/\D/g, '');
  if (!num) return { ok: false, erro: 'sem o número da nota' };
  let ch = String(chave || _chaveDaNota(num) || '').replace(/\D/g, '');
  if (ch.length === 44) logFAV('XML ' + num + ': chave achada na tela (...' + ch.slice(-6) + ')');
  else {
    // não estava na tabela: fazer o mesmo que a pessoa faz à mão
    logFAV('XML ' + num + ': chave não está na tabela — indo pelo "Visualizar NOTA"');
    ch = String(await _chavePeloVisualizarNota(num)).replace(/\D/g, '');
  }
  if (ch.length !== 44)
    return { ok: false, erro: 'não achei a chave de acesso da nota ' + num + ' (nem na tabela, nem no Visualizar NOTA)' };

  let dados = null;
  try { dados = await obterDadosNFA(); } catch (e) { logFAV('XML ' + num + ': sem os dados da pesagem (' + e.message + ') — sigo assim mesmo'); }

  const espera = _esperarXML(num, 60000);          // armado antes de pedir
  const r = await new Promise((res) => {
    try {
      chrome.runtime.sendMessage({ action: 'BAIXAR_XML_NFA', numero: num, chave: ch, dados: dados || null }, (x) => {
        if (chrome.runtime.lastError)
          return res({ ok: false, erro: 'o robô não respondeu: ' + chrome.runtime.lastError.message });
        res(x || { ok: false, erro: 'o robô respondeu vazio — recarregue a página (F5) e tente de novo' });
      });
    } catch (e) { res({ ok: false, erro: e.message }); }
  });
  logFAV('XML ' + num + ': robô respondeu ' + JSON.stringify(r));
  if (!r.ok) { _pararEsperaXML(); return r; }   // inclui "ocupado": há outro XML em curso
  const fim = await espera;
  logFAV('XML ' + num + ': ' + (fim.ok ? 'arquivado' : 'não arquivado — ' + (fim.erro || '')));
  return fim;
}

async function registrarNFAcomPDF(pdf_base64, origem) {
  const dados = await obterDadosNFA();
  if (!dados) { atualizarStatus('⚠️ Sem os dados da NFA nesta aba — emita pelo app para registrar.', 'erro'); return false; }
  logFAV('Registrando NFA no backend (' + origem + ')');
  atualizarStatus('📤 Registrando a nota — Drive, planilha e envio ao destinatário...', 'info');
  const resp = await new Promise(r => {
    const numeroTela = _numeroNFAnaTela();
    // só reserva: o número de verdade sai da chave de acesso, lida do PDF
    if (numeroTela) logFAV('Número da nota na tela (reserva): ' + numeroTela);
    try { chrome.runtime.sendMessage({ action: 'PROCESSAR_PDF_NFA', pdf_base64: pdf_base64, dados_nfa: dados, numero_nfa: numeroTela }, x => r(x || null)); }
    catch (e) { r({ erro: e.message }); }
  });
  if (resp && resp.ok) {
    logFAV('NFA registrada: nº ' + (resp.numero_nfa || '?') + (resp.chave ? ' · chave lida do PDF' : ' · PDF sem chave'));
    _registroPendente = false;
    _ultimaNFAnum = String(resp.numero_nfa || '').replace(/\D/g, '');
    _ultimaNFA = { numero: _ultimaNFAnum, chave: resp.chave || '', arquivo: '', pasta_url: resp.pasta_url || '', placa: dados.placa || '' };
    definirEtapa('registrar');
    _statusNota();
    return true;
  }
  const err = (resp && (resp.erro || resp.error)) || 'sem resposta do servidor';
  logFAV('Falha ao registrar: ' + err);
  if (resp && resp.sem_chave) {
    // Nada foi gravado: PDF com texto e sem chave de acesso não é a DANFE
    _registroPendente = true;
    atualizarStatus('<b>⚠️ Não registrei: este PDF não é a nota</b>' +
      '<div style="font-size:11px;margin-top:5px">Ele não tem chave de acesso — costuma ser a tela do formulário da SEFAZ salva em PDF. ' +
      'Escolha o arquivo certo em <b>📎 Anexar arquivos da nota</b>.</div>' +
      '<div style="font-size:11px;margin-top:6px">Se você conferiu e ele é mesmo a nota, clique em <b>🔢 Informar o nº da nota</b>.</div>', 'erro');
    return false;
  }
  if (resp && resp.sem_numero) {
    // Nada foi gravado. O envio ficou guardado: basta o número.
    _registroPendente = true;
    atualizarStatus('<b>⚠️ Não registrei: falta o número da nota</b>' +
      '<div style="font-size:11px;margin-top:5px">Não achei o número dentro desse PDF. Se ele é mesmo a nota, ' +
      'clique em <b>🔢 Informar o nº da nota</b>. Se for a tela do formulário, escolha o arquivo certo.</div>', 'erro');
    return false;
  }
  atualizarStatus('❌ Não consegui registrar a nota: ' + err +
    '<div style="font-size:11px;margin-top:5px">Use <b>📎 Anexar arquivos da nota</b> e escolha o PDF baixado.</div>', 'erro');
  return false;
}
// Procura o PDF da nota na própria página (link, iframe, embed) e baixa usando a
// sessão da SEFAZ. Retorna o base64 ou null se não achar.
async function procurarPDFnaPagina() {
  const urls = [...document.querySelectorAll('a[href],iframe[src],embed[src],object[data]')]
    .map(e => e.href || e.src || e.getAttribute('data') || '')
    .filter(u => u && /\.pdf|pdf=|imprimir|impressao|danfe|relatorio|documento/i.test(u));
  for (const u of [...new Set(urls)]) {
    try {
      const r = await fetch(u, { credentials: 'include' });
      if (!r.ok) continue;
      const buf = await r.arrayBuffer();
      const cab = String.fromCharCode.apply(null, new Uint8Array(buf.slice(0, 5)));
      if (cab !== '%PDF-') continue;
      logFAV('PDF encontrado na página: ' + u);
      return bufferParaBase64(buf);
    } catch (e) { logFAV('Candidato a PDF falhou (' + u + '): ' + e.message); }
  }
  return null;
}
// Conversa com o background: ler um PDF blob: (só a aba que criou consegue) e
// mostrar no painel o resultado do registro automático do PDF baixado.
if (!window.__FAV_NFA_MSG__) {
  window.__FAV_NFA_MSG__ = true;
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.action) return;
    if (msg.action === 'NUMERO_NFA_NA_TELA') {
      sendResponse({ numero: _numeroNFAnaTela() });
      return true;
    }
    if (msg.action === 'FETCH_PDF') {
      fetch(msg.url, { credentials: 'include' })
        .then(r => r.arrayBuffer())
        .then(b => {
          // Só vale se for PDF de verdade. Sem esta conferência, uma página de
          // erro ou de login da SEFAZ subia para o Drive com cara de nota.
          const cab = String.fromCharCode.apply(null, new Uint8Array(b.slice(0, 5)));
          if (cab !== '%PDF-') return sendResponse({ ok: false, erro: 'o endereço não devolveu um PDF' });
          sendResponse({ ok: true, b64: bufferParaBase64(b) });
        })
        .catch(e => sendResponse({ ok: false, erro: e.message }));
      return true; // resposta assíncrona
    }
    if (msg.action === 'XML_ANDAMENTO') {
      logFAV('XML ' + (msg.numero || '') + ': ' + (msg.passo || ''));
      /* Busca de fundo (painel acabou de abrir, robô preenchendo outra nota)
         não toma a tela; a da nota recém-registrada já tem o seu resumo. */
      const minha = _ultimaNFA && _ultimaNFA.numero === String(msg.numero || '');
      if (!_xmlSilencioso && !minha)
        atualizarStatus('🧾 Nota ' + (msg.numero || '') + ' — ' + (msg.passo || '') + '...', 'info');
      return true;
    }
    if (msg.action === 'XML_RESULTADO') {
      const num = String(msg.numero || '');
      if (_aguardandoXML && (!_aguardandoXML.numero || _aguardandoXML.numero === num))
        _aguardandoXML.pronto({ ok: !!msg.ok, erro: msg.erro || '' });
      const minha = _ultimaNFA && _ultimaNFA.numero === num;
      if (msg.ok) {
        logFAV('XML da nota ' + num + ' arquivado' + (msg.arquivo ? ' · ' + msg.arquivo : ''));
        if (minha) _statusNota('ok');
        else if (!_xmlSilencioso) atualizarStatus('<b>🧾 XML arquivado!</b> Nota ' + num +
          '<div style="font-size:11px;margin-top:5px">Na mesma pasta do PDF, no Drive.</div>', 'ok');
      } else {
        logFAV('XML da nota ' + num + ' não arquivado: ' + (msg.erro || ''));
        if (minha && !_filaXMLrodando) _statusNota('pendente', msg.erro);
      }
      _atualizarXMLpend();
      return true;
    }
    if (msg.action === 'NFA_SEM_NUMERO') {
      _registroPendente = true;
      logFAV('Registro recusado: ' + (msg.sem_chave ? 'o PDF baixado não tem chave de acesso. ' : 'sem número da nota. ') + (msg.erro || ''));
      atualizarStatus('<b>⚠️ Não registrei a nota ainda</b>' +
        '<div style="font-size:11px;margin-top:5px">' +
        (msg.sem_chave
          ? 'O PDF que a SEFAZ baixou não tem chave de acesso: não é a nota, é a tela do formulário salva em PDF.'
          : 'Não achei o número — nem dentro do PDF que foi baixado nem na tela.') + '</div>' +
        '<div style="font-size:11px;margin-top:6px">Confira o PDF em Downloads. Se não for a nota, use <b>📎 Anexar arquivos da nota</b> e escolha o arquivo certo. ' +
        'Se for, clique em <b>🔢 Informar o nº da nota</b>.</div>', 'erro');
      return true;
    }
    if (msg.action === 'NFA_REGISTRADA') {
      _registroPendente = false;
      // guardado para o botão do XML não precisar perguntar o número
      if (msg.numero_nfa) _ultimaNFAnum = String(msg.numero_nfa).replace(/\D/g, '');
      definirEtapa('registrar');
      logFAV('NFA registrada automaticamente do PDF baixado: nº ' + (msg.numero_nfa || '?') +
        (msg.chave ? ' · chave lida do PDF' : ' · sem chave'));
      _ultimaNFA = { numero: _ultimaNFAnum, chave: msg.chave || '', arquivo: msg.arquivo || '',
        pasta_url: msg.pasta_url || '', placa: msg.placa || '' };
      _statusNota();
      // com a chave em mãos, o XML é buscado já — sem ir à Consulta NFA
      if (msg.chave) _rodarFilaXML('recem');
    }
    if (msg.action === 'NFA_FALHOU') {
      logFAV('Registro automático falhou: ' + (msg.erro || '?'));
      _registroPendente = !!msg.pendente;
      atualizarStatus('⚠️ Não consegui registrar sozinho (' + (msg.erro || 'erro') + ').' +
        '<div style="font-size:11px;margin-top:5px">' +
        (msg.pendente
          ? 'A nota <b>já foi emitida</b> e o PDF está guardado aqui: toque em <b>"↻ Tentar registrar de novo"</b>.'
          : 'Clique em <b>"📎 Anexar arquivos da nota"</b> e escolha o PDF baixado.') +
        '</div>', 'aviso');
    }
  });
}

async function etapa_Registrar(dados) {
  const txt = document.body.innerText || '';
  const pareceEmitida = /sucesso|emitida|autoriza|protocolo|n[uú]mero da nota/i.test(txt);
  const b64 = await procurarPDFnaPagina();
  if (b64) { definirEtapa('registrar'); if (await registrarNFAcomPDF(b64, 'PDF da página')) _rodarFilaXML('recem'); return; }
  if (pareceEmitida) {
    definirEtapa('registrar');
    atualizarStatus('📄 <b>Nota emitida!</b> Se o registro não vier sozinho em alguns segundos, clique em <b>"📎 Anexar arquivos da nota"</b> e escolha o PDF que a SEFAZ baixou.', 'aviso');
    return;
  }
  atualizarStatus('⏳ Aguardando próxima tela do SEFAZ...' +
    '<div style="font-size:11px;margin-top:5px">Se a nota já saiu, use "📎 Anexar arquivos da nota".</div>', 'aviso');
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
// Preenche um campo NUMÉRICO do PrimeFaces: seta TODOS os inputs com o id
// (inclusive o hidden _hinput que é o que vai pro servidor) e dispara blur.
function setCampoNumero(idParcial, valor) {
  const els = [...document.querySelectorAll('input')].filter(i => i.id && i.id.includes(idParcial));
  if (!els.length || valor === undefined || valor === null || valor === '') return false;
  els.forEach(el => {
    try {
      el.focus && el.focus();
      el.value = valor;
      ['input','change','keyup','blur'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
    } catch (e) {}
  });
  return true;
}
function setInputPorId(idParcial, valor) {
  const el = [...document.querySelectorAll('input')].find(i => i.id && i.id.includes(idParcial) && i.offsetParent !== null);
  if (!el || valor === undefined || valor === null || valor === '') return false;
  el.focus(); el.value = valor;
  ['input','change','keyup','blur'].forEach(ev => el.dispatchEvent(new Event(ev, { bubbles: true })));
  return true;
}

function setSelectPorId(idParcial, textoOuValor) {
  const sel = [...document.querySelectorAll('select')].find(s => s.id && s.id.includes(idParcial));
  if (!sel || !textoOuValor) return false;
  const alvo = String(textoOuValor).toLowerCase().trim();
  let opt = [...sel.options].find(o => o.text.toLowerCase().trim() === alvo);
  if (!opt) opt = [...sel.options].find(o => o.text.toLowerCase().includes(alvo));
  if (!opt) return false;
  sel.value = opt.value;
  ['input','change','blur'].forEach(ev => sel.dispatchEvent(new Event(ev, { bubbles: true })));
  if (typeof sel.onchange === 'function') { try { sel.onchange(); } catch(e){} }
  return true;
}

function formatarDocumento(doc) {
  let n = String(doc).replace(/\D/g, '');
  if (n.length <= 11) { n = n.padStart(11, '0'); return n.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'); }
  n = n.padStart(14, '0'); return n.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
}

function normalizarTexto(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[´`'’.]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ')
    // Tira a UF do fim ("Formoso / MG" e "FORMOSO" viram a mesma coisa). Antes
    // só tirava " GO", o que bastava enquanto tudo saía de Goiás — a 2ª
    // propriedade do produtor fica em Formoso-MG e não casava com a lista.
    // A limpeza vale para os DOIS lados da comparação, então continua simétrica.
    .replace(/\s+(ac|al|ap|am|ba|ce|df|es|go|ma|mt|ms|mg|pa|pb|pr|pe|pi|rj|rn|ro|rr|rs|sc|se|sp|to)\s*$/, '')
    .replace(/\bd\s+/g, 'd').replace(/\s+/g, ' ').trim();
}

function aguardarSefazLivre(timeout = 15000) {
  return new Promise((resolve) => {
    const ini = Date.now();
    const check = () => {
      if (window.__FAV_NFA_PULAR__) { window.__FAV_NFA_PULAR__ = false; return resolve(true); } // ⏭️ pular campo
      const bloqueio = document.querySelector('.ui-blockui, .blockUI, .ui-widget-overlay');
      const temAguarde = [...document.querySelectorAll('div,span')].some(e =>
        e.offsetParent !== null && /aguarde/i.test(e.textContent || '') && (e.textContent||'').length < 30);
      if (!((bloqueio && bloqueio.offsetParent !== null) || temAguarde)) return resolve(true);
      if (Date.now() - ini > timeout) return resolve(false);
      setTimeout(check, 400);
    };
    setTimeout(check, 500);
  });
}

function aguardarPreenchimento(condFn, timeout = 10000) {
  return new Promise((resolve) => {
    const ini = Date.now();
    const check = () => {
      if (window.__FAV_NFA_PULAR__) { window.__FAV_NFA_PULAR__ = false; return resolve(false); } // ⏭️ pular campo
      try { if (condFn()) return resolve(true); } catch(e){}
      if (Date.now() - ini > timeout) return resolve(false);
      setTimeout(check, 300);
    };
    check();
  });
}

// CONFIRMA a caixa "Atenção" do SEFAZ (botão Confirmar). Robusta: espera a caixa surgir.
function clicarRobusto(el){
  // 1) eventos de mouse completos
  try {
    var r = el.getBoundingClientRect();
    var cx = r.left + r.width/2, cy = r.top + r.height/2;
    ['pointerover','mouseover','pointerdown','mousedown','focus','pointerup','mouseup','click'].forEach(function(tipo){
      var ev;
      if (tipo === 'focus') { try { el.focus(); } catch(e){} return; }
      ev = new MouseEvent(tipo, {bubbles:true, cancelable:true, view:window, clientX:cx, clientY:cy, button:0});
      el.dispatchEvent(ev);
    });
  } catch(e){}
  // 2) .click() nativo
  try { el.click(); } catch(e){}
  // 3) executa o onclick inline do botão (PrimeFaces usa onclick p/ disparar AJAX)
  try {
    var oc = el.getAttribute && el.getAttribute('onclick');
    if (oc) { (new Function(oc)).call(el); }
  } catch(e){}
  // 4) se o botão estiver dentro de <a> ou tiver handler no pai, tenta o pai também
  try {
    var pai = el.closest('a[onclick], button[onclick]');
    if (pai && pai !== el) {
      var oc2 = pai.getAttribute('onclick');
      if (oc2) { (new Function(oc2)).call(pai); }
    }
  } catch(e){}
}

/* A página está processando? Enquanto o PrimeFaces trabalha ele põe um
   bloqueio por cima da tela ("Aguarde..."). Olhar isso é o que permite
   desistir cedo de esperar uma caixa que não vem. O content script roda em
   mundo isolado e não enxerga PrimeFaces.ajax nem jQuery.active, então a
   leitura é pelo DOM mesmo. */
function _paginaOcupada() {
  if (document.readyState !== 'complete') return true;
  const sel = '.ui-blockui, [id$="_blocker"], .ui-ajax-status, #statusDialog, .ui-dialog[role="alertdialog"]';
  return [...document.querySelectorAll(sel)].some(e => {
    const st = window.getComputedStyle(e);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    // offsetParent não serve aqui: o bloqueio do PrimeFaces é position:fixed,
    // e para esses o offsetParent é sempre null — a tela ficava "parada" com
    // o bloqueio bem na frente.
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}
/* Antes esta função varria o tempo INTEIRO antes de desistir: sem caixa
   nenhuma na tela eram 8 segundos parados a cada chamada, 14 chamadas por
   nota — cerca de 2 dos 3,5 minutos da emissão. Agora desiste assim que a
   página está parada e nenhuma caixa apareceu; o tempo cheio só vale
   enquanto a página ainda está processando alguma coisa. */
async function confirmarCaixa(timeout = 8000) {
  const ini = Date.now();
  const PASSO = 120, PARADA_OK = 700;
  let parada = 0;

  // Um diálogo PrimeFaces está ABERTO se NÃO tem a classe ui-overlay-hidden e está no DOM visível
  function dialogAberto(d){
    if (!d) return false;
    if (d.className && d.className.indexOf('ui-overlay-hidden') >= 0) return false;
    var st = window.getComputedStyle(d);
    if (st.display === 'none' || st.visibility === 'hidden') return false;
    return true;
  }

  function acharBotaoConfirmar(raiz){
    var botoes = [...raiz.querySelectorAll('button, input[type=button], input[type=submit], a')];
    function txtBtn(x){ return (x.textContent||x.value||'').trim().toLowerCase(); }
    var b = botoes.find(x => txtBtn(x) === 'confirmar');
    if (!b) b = botoes.find(x => /confirmar/.test(txtBtn(x)) && !/cancelar/.test(txtBtn(x)));
    if (!b) b = botoes.find(x => /^(sim|ok|continuar|prosseguir)$/.test(txtBtn(x)) && !/cancelar/.test(txtBtn(x)));
    return b || null;
  }

  while (Date.now() - ini < timeout) {
    // 0) Popup "Condicionante" (ex.: MANTEM O CREDITO): marcar "Aceito os Termos" e Confirmar
    var dlgCond = [...document.querySelectorAll('.ui-dialog, .ui-confirm-dialog, [id*="ondicionante"]')]
      .find(d => dialogAberto(d) && /aceito os termos|condicionante/i.test(d.textContent||''));
    if (dlgCond) {
      // marca o checkbox (nativo ou estilizado do PrimeFaces)
      var chk = dlgCond.querySelector('input[type=checkbox]');
      var chkBox = dlgCond.querySelector('.ui-chkbox-box');
      var marcado = chk ? chk.checked : (chkBox && /ui-state-active/.test(chkBox.className||''));
      if (!marcado) {
        // Fica no log qual termo foi aceito em nome de quem emite — o painel
        // marca sozinho e ninguém chega a ler o texto na tela.
        const termo = (dlgCond.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        logFAV('confirmarCaixa: Condicionante -> marcando "Aceito os Termos" | termo: ' + termo);
        if (chkBox) clicarRobusto(chkBox); else if (chk) clicarRobusto(chk);
        await wait(700);
      }
      var bC = acharBotaoConfirmar(dlgCond);
      if (bC) {
        logFAV('confirmarCaixa: Condicionante -> Confirmar');
        clicarRobusto(bC);
        await wait(1200);
        var dC2 = [...document.querySelectorAll('.ui-dialog, .ui-confirm-dialog, [id*="ondicionante"]')]
          .find(d => dialogAberto(d) && /aceito os termos|condicionante/i.test(d.textContent||''));
        if (!dC2) { await wait(300); return true; }
      }
      await wait(500);
      continue; // insiste no Condicionante até fechar (ou estourar o timeout)
    }
    // 1) Mira a caixa específica de troca de operação (id fixo do SEFAZ)
    var alvo = null;
    var cfop = document.getElementById('form:tabView:confirmDialogCFOP');
    if (cfop && dialogAberto(cfop)) {
      alvo = acharBotaoConfirmar(cfop);
    }
    // 2) Qualquer diálogo aberto com o texto característico
    if (!alvo) {
      var dlgs = [...document.querySelectorAll('.ui-dialog, .ui-confirm-dialog')]
        .filter(d => dialogAberto(d) && /alterar a opera|informados novamente|deseja continuar/i.test(d.textContent||''));
      for (const d of dlgs) { alvo = acharBotaoConfirmar(d); if (alvo) break; }
    }

    if (alvo) {
      logFAV('confirmarCaixa: CONFIRMAR ->', alvo.id, '| txt:', (alvo.textContent||alvo.value||'').trim());
      clicarRobusto(alvo);
      await wait(1200);
      // verifica se a caixa CFOP fechou
      var c2 = document.getElementById('form:tabView:confirmDialogCFOP');
      var aindaAberta = (c2 && dialogAberto(c2)) ||
        [...document.querySelectorAll('.ui-dialog, .ui-confirm-dialog')]
          .some(d => dialogAberto(d) && /alterar a opera|informados novamente|deseja continuar/i.test(d.textContent||''));
      if (!aindaAberta) { await wait(300); return true; }
      parada = 0;   // a caixa está aberta: não contar como página parada
    }
    // Nenhuma caixa nesta volta: só continua esperando se a página estiver
    // trabalhando. Parada e sem caixa = não vai vir nenhuma.
    if (_paginaOcupada()) parada = 0; else parada += PASSO;
    if (parada >= PARADA_OK) {
      logFAV('sem caixa de confirmação (página parada em ' + ((Date.now() - ini) / 1000).toFixed(1) + 's)');
      return false;
    }
    await wait(PASSO);
  }
  logFAV('sem caixa de confirmação pendente (tempo esgotado em ' + (timeout / 1000) + 's)');
  return false;
}

// Seleciona num PrimeFaces SelectOneMenu clicando no componente visual + confirma a caixa
async function selecionarPrimeFaces(baseIdParcial, texto) {
  if (!texto) return false;
  let widget = null;
  const iniW = Date.now();
  while (Date.now() - iniW < 8000) {
    widget = [...document.querySelectorAll('div.ui-selectonemenu')].find(d =>
      d.id && d.id.includes(baseIdParcial) && d.offsetParent !== null);
    if (widget) break;
    await wait(300);
  }
  if (!widget) return false;
  const trigger = widget.querySelector('.ui-selectonemenu-trigger') || widget;
  const panel = document.getElementById(widget.id + '_panel');
  const alvo = String(texto).toLowerCase().trim();
  const alvoNorm = normalizarTexto(texto);
  const codAlvo = String(texto).replace(/\D/g,'').slice(-4);
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    trigger.click();
    await wait(500);
    let itens = [];
    const iniP = Date.now();
    while (Date.now() - iniP < 6000) {
      const p = panel || document.getElementById(widget.id + '_panel');
      itens = p ? [...p.querySelectorAll('li.ui-selectonemenu-item, li')] : [];
      const reais = itens.filter(li => (li.textContent||'').trim() && (li.textContent||'').trim() !== '-');
      if (reais.length > 0) { itens = reais; break; }
      await wait(300);
    }
    if (itens.length === 0) { await wait(600); continue; }
    // Ordem de prioridade do match (do mais preciso para o menos):
    // 1) texto idêntico
    let item = itens.find(li => (li.textContent||'').toLowerCase().trim() === alvo);
    // 2) normalizado idêntico (ignora acento/apóstrofo)
    if (!item) item = itens.find(li => normalizarTexto(li.textContent) === alvoNorm);
    // 3) código exato no FINAL da opção (ex: "...- 5101") — só se o alvo tiver um código de 4 díg.
    if (!item && codAlvo.length === 4) {
      var reCod = new RegExp('[-\\s]' + codAlvo + '\\s*$');   // termina em "- 5101" ou " 5101"
      item = itens.find(li => reCod.test((li.textContent||'').trim()));
    }
    // 4) o alvo é um texto longo e a opção começa igual (primeiros 25 chars normalizados)
    if (!item && alvoNorm.length >= 12) {
      var ini = alvoNorm.slice(0, 25);
      item = itens.find(li => normalizarTexto(li.textContent).indexOf(ini) === 0);
    }
    // 5) só então tenta inclusão (menos preciso) — exige alvo longo p/ evitar falso match
    if (!item && alvoNorm.length >= 12) item = itens.find(li => normalizarTexto(li.textContent).includes(alvoNorm));
    if (!item) item = itens.find(li => (li.textContent||'').toLowerCase().includes(alvo) && alvo.length >= 12);
    if (item) {
      item.click();
      await wait(900);
      await confirmarCaixa(6000);   // confirma a caixa "Atenção" que aparece após selecionar
      return true;
    }
    trigger.click();
    await wait(600);
  }
  return false;
}

// ─── ETAPAS ───────────────────────────────────────────────────────────────────
async function etapa_TelaInicial() {
  try { sessionStorage.removeItem('fav_dest_pesquisado'); sessionStorage.removeItem('fav_nfa_parar'); } catch(e){}
  definirEtapa('tipo');
  atualizarStatus('Abrindo formulário...');
  await aguardarElemento(['input[value*="Emitir"]','button']);
  await clicarBotao('Emitir Nota Fiscal');
}

async function etapa_TipoNota(dados) {
  atualizarStatus('Selecionando tipo de nota...');
  await wait(DELAY);
  const valorAlvo = (dados.tipo_nota === 'GADO') ? '2' : '1';
  const radios = document.querySelectorAll('input[type=radio][name*="radioTipoNovaNota"]');
  let achou = false;
  for (const radio of radios) {
    if (radio.value === valorAlvo) { radio.checked = true; radio.click(); radio.dispatchEvent(new Event('change', { bubbles: true })); achou = true; break; }
  }
  if (!achou && radios.length >= 2) {
    const idx = (dados.tipo_nota === 'GADO') ? 1 : 0;
    radios[idx].checked = true; radios[idx].click(); radios[idx].dispatchEvent(new Event('change', { bubbles: true }));
  }
  await wait(600);
  const prefixo = (radios[0] && radios[0].name) ? radios[0].name.split(':')[0] : '';
  const botoes = [...document.querySelectorAll('input[type=submit],input[type=button],button')];
  let ok = botoes.find(b => (b.value === 'OK' || b.textContent.trim() === 'OK') && prefixo && b.id.startsWith(prefixo));
  if (!ok) ok = botoes.find(b => (b.value === 'OK' || b.textContent.trim() === 'OK') && b.offsetParent !== null);
  if (!ok) throw new Error('Botão OK do tipo de nota não encontrado');
  ok.click();
  await wait(DELAY * 2);
}

/* O produtor tem DUAS propriedades: mesmo nome, mesmo CPF, inscrições estaduais
   diferentes. Quem escolhe a inscrição é o login do portal, não o robô — e da
   tela do emitente em diante nada mais denuncia o erro: a nota sai inteira,
   bonita e pela inscrição errada, o que é problema fiscal para desfazer.
   Por isso aqui a IE que está na tela é conferida com a do contrato antes de
   seguir. Se o contrato vier sem IE (backend antigo), a conferência é pulada. */
function _soDigitos(v){ return String(v == null ? '' : v).replace(/\D/g, ''); }
async function etapa_Emitente(dados) {
  const campoIE = [...document.querySelectorAll('input')]
    .find(i => i.id && i.id.includes('inscricaoEstadualEmitente'));
  const ieTela = campoIE ? _soDigitos(campoIE.value) : '';
  const ieContrato = _soDigitos(dados.emitente_ie);
  if (ieContrato && ieTela && ieContrato !== ieTela) {
    atualizarStatus(
      '⛔ <b>INSCRIÇÃO ERRADA — parei aqui.</b><br>' +
      'O contrato é da IE <b>' + (dados.emitente_ie || '—') + '</b>, mas o portal está emitindo pela IE <b>' + campoIE.value + '</b>.<br>' +
      'Saia do SEFAZ e entre pela inscrição certa (ou corrija o emitente do contrato no app). Depois clique "▶ Continuar IA".',
      'erro');
    return;
  }
  atualizarStatus('Emitente: ' + (dados.emitente_nome || dados.emitente) +
    (ieTela ? ' · IE ' + campoIE.value + ' ✓' : '') + '. Continuando...');
  await wait(DELAY); await wait(400);
  await clicarBotao(['Continuar', 'Continuar >>', 'Próximo', 'Avançar']);
}

async function etapa_Destinatario(dados) {
  await wait(800);
  const nomeDest = [...document.querySelectorAll('input[type=text]')].find(i =>
    /nome|razao/i.test(i.id) && i.offsetParent !== null && !/emitente/i.test(i.id));
  const jaPreenchido = nomeDest && ((nomeDest.value && nomeDest.value.trim().length > 2) || (nomeDest.placeholder && nomeDest.placeholder.trim().length > 2));
  if (jaPreenchido) {
    atualizarStatus('Destinatário já preenchido. Continuando...');
    await wait(1000); await aguardarSefazLivre(12000); await wait(800);
    if (!clicarBotaoVisivelPorId('btnContinuarDest')) {
      const btn = [...document.querySelectorAll('input[type=submit],input[type=button],button,a')].find(b => /continuar/i.test(b.textContent || b.value || '') && b.offsetParent !== null);
      if (btn) btn.click();
    }
    await wait(DELAY * 2); return;
  }
  atualizarStatus('Destinatário: preenchendo documento...');
  await wait(DELAY);
  const docRaw = dados.destinatario_cnpj || dados.destinatario_cpf || '';
  if (docRaw) {
    const campoDoc = [...document.querySelectorAll('input[type=text]')].find(i => /cnpj|cpf/i.test(i.id) && i.offsetParent !== null);
    if (campoDoc) {
      campoDoc.focus(); campoDoc.value = formatarDocumento(docRaw);
      ['input','change','keyup','blur'].forEach(ev => campoDoc.dispatchEvent(new Event(ev, { bubbles: true })));
      await wait(400);
    }
  }
  atualizarStatus('Destinatário: pesquisando dados...');
  if (!await clicarPorId('btPesquisar')) { try { await clicarBotao('Pesquisar'); } catch(e){} }
  await wait(2000); await aguardarSefazLivre(20000); await wait(1500);
  atualizarStatus('Destinatário: continuando...');
  if (!clicarBotaoVisivelPorId('btnContinuarDest')) {
    const btn = [...document.querySelectorAll('input[type=submit],input[type=button],button,a')].find(b => /continuar/i.test(b.textContent || b.value || '') && b.offsetParent !== null);
    if (btn) { btn.click(); await wait(DELAY * 2); } else throw new Error('Botão Continuar do destinatário não encontrado');
  } else { await wait(DELAY * 2); }
}

async function etapa_Transporte(dados) {
  const transpDoc = dados.transportadora_cnpj || dados.transp_cnpj || '';
  if (transpDoc) {
    const nomeTransp = [...document.querySelectorAll('input')].find(i => /nomeRazaoSocialTransporte/i.test(i.id) && i.offsetParent !== null);
    const jaPesq = nomeTransp && ((nomeTransp.value && nomeTransp.value.trim().length > 2) || (nomeTransp.placeholder && nomeTransp.placeholder.trim().length > 2));
    if (!jaPesq) {
      setInputPorId('cpfCnpjTransporte', formatarDocumento(transpDoc));
      await wait(500);
      const btnP = [...document.querySelectorAll('input,button')].find(b => /pesquisar/i.test((b.value||'')+(b.textContent||'')) && b.offsetParent !== null);
      if (btnP) btnP.click();
      atualizarStatus('Transporte: pesquisando transportadora...');
      await wait(2500); await aguardarSefazLivre(15000); await wait(1000);
      // Se a busca não achou (transportadora de OUTRO ESTADO / não cadastrada em GO),
      // pausa para o usuário digitar a transportadora manualmente e depois clicar Continuar IA.
      const nomeDepois = [...document.querySelectorAll('input')].find(i => /nomeRazaoSocialTransporte/i.test(i.id) && i.offsetParent !== null);
      const achou = nomeDepois && nomeDepois.value && nomeDepois.value.trim().length > 2;
      if (!achou) {
        window.__FAV_NFA_PARAR__ = true;
        try { sessionStorage.setItem('fav_nfa_parar', '1'); } catch(e){}
        atualizarStatus('⚠️ Transportadora não encontrada (provável de OUTRO ESTADO). Preencha a transportadora MANUALMENTE (nome e endereço) e depois clique "▶ Continuar IA".', 'aviso');
        throw new Error('PARADO_PELO_USUARIO');
      }
    }
  }
  atualizarStatus('Transporte: data...');
  if (dados.data_transporte) setInputPorId('dataTransporte', dados.data_transporte);
  await wait(400);
  if (dados.origem_mercadoria) {
    atualizarStatus('Transporte: origem da mercadoria...');
    if (!await selecionarPrimeFaces('municipioMercadoriaTransporte', dados.origem_mercadoria)) setSelectPorId('municipioMercadoriaTransporte', dados.origem_mercadoria);
  }
  await wait(400);
  if (dados.responsavel_frete) {
    atualizarStatus('Transporte: responsável pelo frete...');
    if (!await selecionarPrimeFaces('responsavelFrete', dados.responsavel_frete)) setSelectPorId('responsavelFrete', dados.responsavel_frete);
  }
  await wait(400);
  if (dados.peso_liquido_kg) setInputPorId('pesoLiquidoTransporte', dados.peso_liquido_kg);
  if (dados.peso_bruto_kg) setInputPorId('pesoBrutoTransporte', dados.peso_bruto_kg);
  await wait(400);
  atualizarStatus('Transporte: Veículo Automotor...');
  if (!await selecionarPrimeFaces('tipoDeTransporte', 'Veículo Automotor')) setSelectPorId('tipoDeTransporte', 'Veículo Automotor');
  await wait(1800); await aguardarSefazLivre(12000);
  atualizarStatus('Transporte: placa...');
  await aguardarPreenchimento(() => [...document.querySelectorAll('input')].some(i => /placa/i.test(i.id) && i.offsetParent !== null), 8000);
  if (dados.placa) { setInputPorId('placa', String(dados.placa).toUpperCase().replace(/[^A-Z0-9]/g,'')); await wait(1000); await aguardarSefazLivre(10000); }
  atualizarStatus('Transporte: UF do veículo...');
  await wait(600);
  if (dados.uf_veiculo) { if (!await selecionarPrimeFaces('ufVeiculo', dados.uf_veiculo)) setSelectPorId('ufVeiculo', dados.uf_veiculo); }
  await wait(1000); await aguardarSefazLivre(8000);
  if (dados.municipio_veiculo) {
    atualizarStatus('Transporte: município do veículo...');
    await wait(800);
    if (!await selecionarPrimeFaces('municipioVeiculo', dados.municipio_veiculo)) setSelectPorId('municipioVeiculo', dados.municipio_veiculo);
  }
  await wait(800); await aguardarSefazLivre(8000);
  atualizarStatus('Transporte: continuando...');
  await aguardarSefazLivre(10000);
  if (!clicarBotaoVisivelPorId('j_idt362')) {
    const btn = [...document.querySelectorAll('button,input[type=submit],input[type=button]')].find(b => /continuar/i.test(b.textContent||b.value||'') && b.offsetParent !== null);
    if (btn) btn.click();
  }
  await wait(DELAY * 2);
}

async function selecionarDispositivoLegal(valorContrato) {
  // localiza o <select> nativo do Dispositivo Legal
  const sel = document.getElementById('form:tabView:dispositivoLegalProduto_input');
  if (!sel) { logFAV('Dispositivo Legal: campo não existe, pulando'); return false; }

  // campo desabilitado = não há dispositivo legal para esta operação (ex: vendas 5101) -> PULA
  if (sel.disabled) { logFAV('Dispositivo Legal: desabilitado (venda/sem benefício), pulando'); return false; }

  // opções reais (descarta o placeholder e o "Nenhum...")
  const opcoes = [...sel.options].map(o => (o.text||'').trim());
  const temReais = opcoes.some(t => t &&
    !/^selecione somente/i.test(t) &&
    !/nenhum dispositivo legal/i.test(t));
  if (!temReais) { logFAV('Dispositivo Legal: só placeholder, pulando'); return false; }

  // se o contrato não informou um dispositivo legal, deixa no placeholder (não obrigatório)
  if (!valorContrato) { logFAV('Dispositivo Legal: habilitado mas contrato não informou — deixando em branco'); return false; }

  // JÁ SELECIONADO com o valor DO CONTRATO? Não re-seleciona — evita novo postback.
  // (Prioriza o label visível; o select nativo pode marcar a 1ª opção por padrão.)
  const lblDL = [...document.querySelectorAll('[id$="_label"]')].find(e => e.id.includes('dispositivoLegalProduto') && e.offsetParent !== null);
  const atualSel = ((lblDL ? lblDL.textContent : ((sel.options[sel.selectedIndex] || {}).text || '')) || '').trim();
  const normDL = (t) => String(t||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toUpperCase().replace(/\s+/g,' ').trim();
  const aDL = normDL(atualSel), bDL = normDL(valorContrato);
  if (aDL && bDL && !/^SELECIONE/.test(aDL) && !/^[-–—\s]+$/.test(atualSel) && (aDL === bDL || aDL.includes(bDL) || bDL.includes(aDL))) {
    logFAV('Dispositivo Legal: já selecionado ✓ ("' + atualSel + '")');
    return false;
  }

  // seleciona via PrimeFaces pelo texto do contrato
  logFAV('Dispositivo Legal: selecionando "' + valorContrato + '"');
  const ok = await selecionarPrimeFaces('dispositivoLegalProduto', valorContrato);
  if (!ok) setSelectPorId('dispositivoLegalProduto', valorContrato);
  await confirmarCaixa(5000);
  await aguardarSefazLivre(8000);
  return true;
}

async function etapa_Produtos(dados) {
  atualizarStatus('Produtos: preenchendo...');
  await wait(DELAY);
  // Condicionante pendente do Adicionar anterior? Confirma JÁ — a gravação do
  // produto completa aqui, e o check abaixo encontra a tabela preenchida
  // (corta a re-verificação de todos os campos após o reload).
  await confirmarCaixa(4000);
  await wait(600);
  const jaAdicionado = [...document.querySelectorAll('table, .ui-datatable')].some(t => {
    const txt = (t.textContent||'');
    if (/nenhum produto adicionado/i.test(txt)) return false;
    return [...t.querySelectorAll('tbody tr')].some(tr => {
      const c = (tr.textContent||'');
      return /\d{3,}/.test(c) && !/nenhum/i.test(c) && (c.toUpperCase().includes('SOJA') || /\d{2,}[.,]\d/.test(c));
    });
  });
  if (jaAdicionado) {
    try { sessionStorage.removeItem('fav_nfa_add_tent'); } catch(e){}
    atualizarStatus('Produto já adicionado. Indo para Continuar...');
    await wait(800); await irParaContinuarProdutos(); return;
  }
  // Texto da opção selecionada num <select> (PrimeFaces esconde o select nativo,
  // então NÃO filtra por visibilidade). Vazio se placeholder ("Selecione...").
  // Lê o texto SELECIONADO de um dropdown PrimeFaces. Prioriza o LABEL VISÍVEL
  // (o que o usuário vê) — o <select> nativo escondido pode vir com a 1ª opção
  // marcada por padrão após o AJAX, dando "já selecionado" FALSO.
  const selTexto = (idParcial) => {
    const limpa = (t) => {
      t = String(t || '').trim();
      if (!t || /^selecione/i.test(t) || /^[-–—\s]+$/.test(t)) return '';
      return t;
    };
    const lbl = [...document.querySelectorAll('[id$="_label"]')].find(e => e.id.includes(idParcial) && e.offsetParent !== null);
    if (lbl) return limpa(lbl.textContent);
    const sel = [...document.querySelectorAll('select')].find(s => s.id && s.id.includes(idParcial));
    if (!sel || sel.selectedIndex < 0) return '';
    return limpa(((sel.options[sel.selectedIndex] || {}).text || ''));
  };
  // Compara textos de opção (sem acentos/caixa/espaços). Só considera "já
  // selecionado" se for O VALOR DESEJADO — não qualquer valor.
  const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  const mesmoTexto = (a, b) => {
    a = norm(a); b = norm(b);
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
  };

  for (let i = 0; i < dados.produtos.length; i++) {
    const prod = dados.produtos[i];
    const qtdStr = String(prod.quantidade).replace('.', ',');
    const valStr = String(prod.valor_unitario).replace('.', ',');
    const lerCampo = (idp) => {
      const el = [...document.querySelectorAll('input')].find(i2 => i2.id && i2.id.includes(idp) && i2.offsetParent !== null);
      return el ? String(el.value||'').trim() : '';
    };
    const produtoNaTabela = () => [...document.querySelectorAll('table, .ui-datatable')].some(t => {
      const txt = (t.textContent||'');
      if (/nenhum produto adicionado/i.test(txt)) return false;
      return [...t.querySelectorAll('tbody tr')].some(tr => /\d{2,}[.,]\d/.test(tr.textContent||''));
    });

    // ⚠️ O SEFAZ às vezes faz RELOAD/reset no meio da etapa, mas costuma PRESERVAR
    // parte do que foi feito. Rodamos a sequência em RODADAS: cada rodada refaz
    // SOMENTE o que estiver vazio e tenta Adicionar; se o SEFAZ resetar algo,
    // a rodada seguinte re-seleciona só o que faltar.
    let adicionadoOk = false;
    for (let rodada = 1; rodada <= 3 && !adicionadoOk; rodada++) {
      if (rodada > 1) { atualizarStatus('Produto: reavaliando os campos (rodada ' + rodada + ')...'); await wait(1500); }

      // 1) Grupo — pula SÓ se o selecionado for o grupo desejado
      if (mesmoTexto(selTexto('grupoProduto'), prod.grupo)) {
        atualizarStatus('Produto: grupo já selecionado ✓ (' + selTexto('grupoProduto') + ')');
      } else {
        atualizarStatus('Produto: grupo ' + prod.grupo + '...');
        if (!await selecionarPrimeFaces('grupoProduto', prod.grupo)) setSelectPorId('grupoProduto', prod.grupo);
        await confirmarCaixa(6000);
        await aguardarSefazLivre(12000);
        await wait(5000);
      }

      // 2) Tipo de Operação / Natureza — pula SÓ se for a operação desejada
      const natBusca = prod.tipo_operacao || prod.natureza || '5101';
      if (mesmoTexto(selTexto('naturezaOperacaoAdmin'), natBusca)) {
        atualizarStatus('Produto: tipo de operação já selecionado ✓');
      } else {
        atualizarStatus('Produto: tipo de operação...');
        if (!await selecionarPrimeFaces('naturezaOperacaoAdmin', natBusca)) setSelectPorId('naturezaOperacaoAdmin', natBusca);
        await confirmarCaixa(6000);
        await aguardarSefazLivre(12000);
        await wait(5000);
      }

      // 3) Nome do Produto — pula SÓ se for o produto desejado
      if (prod.produto && mesmoTexto(selTexto('nomeProdutoAdmin'), prod.produto)) {
        atualizarStatus('Produto: nome já selecionado ✓');
      } else {
        atualizarStatus('Produto: nome do produto...');
        if (prod.produto) { if (!await selecionarPrimeFaces('nomeProdutoAdmin', prod.produto)) setSelectPorId('nomeProdutoAdmin', prod.produto); }
        await confirmarCaixa(6000);
        await aguardarSefazLivre(10000);
        await wait(5000);
      }

      // 4) Quantidade e Valor — SEMPRE re-aplica com o setter robusto (o campo do
      //    SEFAZ tem input escondido que vai pro servidor; só o visível não basta)
      atualizarStatus('Produto: quantidade e valor...');
      await confirmarCaixa(2500); // popup atrasado trava a tela
      setCampoNumero('quantidadeProduto', qtdStr); await wait(700);
      setCampoNumero('valorUnitarioProduto', valStr); await wait(900);
      await aguardarSefazLivre(6000);
      logFAV('Campos lidos → qtd="' + lerCampo('quantidadeProduto') + '" valor="' + lerCampo('valorUnitarioProduto') + '"' + _totalEsperado());
      if (lerCampo('quantidadeProduto') === '' || lerCampo('valorUnitarioProduto') === '') {
        setCampoNumero('quantidadeProduto', qtdStr); await wait(700);
        setCampoNumero('valorUnitarioProduto', valStr); await wait(900);
      }

      // 5) Dispositivo Legal — por ÚLTIMO entre os selects (sequência da página).
      //    A caixa "Condicionante" costuma aparecer DEPOIS dele → janela LONGA.
      atualizarStatus('Produto: dispositivo legal...');
      const usouDispLegal = await selecionarDispositivoLegal(prod.dispositivo_legal);
      if (usouDispLegal) {
        await confirmarCaixa(12000);        // Condicionante pós-dispositivo (Aceito os Termos)
        await aguardarSefazLivre(15000); await wait(1500);
        // o postback pode limpar qtd/valor — re-aplica
        setCampoNumero('quantidadeProduto', qtdStr); await wait(600);
        setCampoNumero('valorUnitarioProduto', valStr); await wait(800);
        logFAV('Pós-dispositivo → qtd="' + lerCampo('quantidadeProduto') + '" valor="' + lerCampo('valorUnitarioProduto') + '"' + _totalEsperado());
      } else await wait(500);

      // 5.5) Observações Complementares (aba Produtos) — o texto vem do CONTRATO
      //      (info_complementar). Sequência da página: ... dispositivo legal →
      //      informações complementares → Adicionar.
      /* Sem acento: o nome do motorista saiu "JOSAA ANDRAA" na nota impressa.
         Texto fiscal é escrito em maiúsculas sem acento de qualquer forma, e
         assim nenhum caractere se perde pelo caminho. */
      const obsTexto = _semAcento(String(dados.info_complementar || prod.obs || '').trim());
      if (obsTexto) {
        const ta = [...document.querySelectorAll('textarea')].find(t =>
          t.offsetParent !== null && /observac|complement/i.test((t.id||'') + ' ' + (t.name||'')));
        if (ta) {
          if (String(ta.value||'').trim() !== obsTexto) {
            ta.focus();
            ta.value = obsTexto;
            ['input','change','keyup','blur'].forEach(ev => ta.dispatchEvent(new Event(ev, { bubbles: true })));
            logFAV('Observações complementares preenchidas ✓ (' + obsTexto.length + ' caracteres)');
          } else {
            logFAV('Observações complementares já preenchidas ✓');
          }
          await wait(700);
        } else {
          logFAV('Observações: textarea não encontrado nesta tela — seguindo');
        }
      }

      // 6) Adicionar — só com TODOS os campos ok; conta tentativas em sessionStorage
      //    (sobrevive ao reload do SEFAZ — sem isso o reload zera o contador e vira loop)
      if (!selTexto('grupoProduto') || !selTexto('naturezaOperacaoAdmin') || !selTexto('nomeProdutoAdmin')) {
        atualizarStatus('Produto: um dos campos resetou — reavaliando...');
        continue; // rodada seguinte re-seleciona o que faltar
      }
      let addTent = 0;
      try { addTent = parseInt(sessionStorage.getItem('fav_nfa_add_tent') || '0', 10) || 0; } catch(e){}
      if (addTent >= 3) {
        try { sessionStorage.removeItem('fav_nfa_add_tent'); } catch(e){}
        window.__FAV_NFA_PARAR__ = true;
        try { sessionStorage.setItem('fav_nfa_parar', '1'); } catch(e){}
        atualizarStatus('⚠️ O Adicionar recarregou a página 3x sem gravar o produto. CONFIRA na tela: Valor Unitário (' + valStr + '), a caixa "Aceito os Termos" se aparecer, e clique Adicionar manualmente. Depois "▶ Continuar IA".', 'aviso');
        throw new Error('PARADO_PELO_USUARIO');
      }
      try { sessionStorage.setItem('fav_nfa_add_tent', String(addTent + 1)); } catch(e){}
      await confirmarCaixa(3000); // caixa pendente antes do Adicionar
      // Anti-duplicação: se o produto JÁ entrou na tabela (ex.: o clique anterior
      // gravou mas a página recarregou antes da verificação), NÃO clica de novo.
      if (produtoNaTabela()) {
        logFAV('Produto já está na tabela — não clico Adicionar de novo (anti-duplicação)');
        adicionadoOk = true;
        try { sessionStorage.removeItem('fav_nfa_add_tent'); } catch(e){}
        break;
      }
      atualizarStatus('Produto: adicionando... (tentativa ' + (addTent + 1) + ')');
      await wait(500);
      const btnAdd = [...document.querySelectorAll('input,button')].find(b => /adicionar/i.test((b.value||'')+(b.textContent||'')) && b.offsetParent !== null && !b.disabled);
      if (btnAdd) { btnAdd.click(); await wait(DELAY); }
      await aguardarSefazLivre(20000);
      await confirmarCaixa(8000);
      await aguardarSefazLivre(20000);
      await wait(2000);
      adicionadoOk = produtoNaTabela();
      if (adicionadoOk) { try { sessionStorage.removeItem('fav_nfa_add_tent'); } catch(e){} }
    }

    if (!adicionadoOk) {
      window.__FAV_NFA_PARAR__ = true;
      try { sessionStorage.setItem('fav_nfa_parar', '1'); } catch(e){}
      atualizarStatus('⚠️ Não consegui ADICIONAR o produto após 3 rodadas. Confira os campos (Qtd: ' + qtdStr + ' · Valor: ' + valStr + '), clique Adicionar manualmente e depois "▶ Continuar IA".', 'aviso');
      throw new Error('PARADO_PELO_USUARIO');
    }
  }
  await irParaContinuarProdutos();
}

async function irParaContinuarProdutos() {
  atualizarStatus('Produtos: continuando...');
  await aguardarSefazLivre(20000);
  await wait(1500);
  // tenta avançar até 3x — se a validação segurar a tela na aba Produtos, re-clica
  for (let t = 1; t <= 3; t++) {
    const btnCont = [...document.querySelectorAll('input,button')].find(b => /continuar/i.test((b.value||'')+(b.textContent||'')) && b.offsetParent !== null);
    if (btnCont) btnCont.click();
    await wait(1500);
    await confirmarCaixa(6000);
    await aguardarSefazLivre(15000);
    await wait(DELAY * 2);
    const aindaEmProdutos = [...document.querySelectorAll('input,select')].some(e => e.id && e.id.includes('quantidadeProduto') && e.offsetParent !== null);
    if (!aindaEmProdutos) return; // avançou (resumo/informações complementares)
    atualizarStatus('Produtos: tela não avançou — tentando Continuar de novo (' + t + '/3)...');
    await wait(1200);
  }
  atualizarStatus('⚠️ Não consegui avançar da aba Produtos. Clique "Continuar" manualmente na página e depois "▶ Continuar IA".', 'aviso');
}

async function etapa_Resumo(dados) {
  definirEtapa('resumo');
  atualizarStatus('Revisando resumo...');
  await wait(DELAY);
  if (dados.info_complementar) {
    const ta = document.querySelector('textarea[id*="informacoes"],textarea[id*="complementar"],textarea[id*="Informacoes"]');
    if (ta) { ta.value = dados.info_complementar; ta.dispatchEvent(new Event('change',{bubbles:true})); }
  }
  // Resumo de conferência (fluxo de informação): mostra o principal antes de enviar
  const prod = (dados.produtos && dados.produtos[0]) || {};
  const fmtKg = v => v ? Number(String(v).replace(',','.')).toLocaleString('pt-BR') + ' kg' : '—';
  const linhas = [
    '👤 ' + (dados.destinatario_nome || '—'),
    '📦 ' + (prod.produto || '—'),
    '⚖️ Líq.: ' + fmtKg(dados.peso_liquido_kg) + (dados.peso_bruto_kg ? ' · Bruto: ' + fmtKg(dados.peso_bruto_kg) : ''),
    '🚚 ' + (dados.placa || '—') + (dados.uf_veiculo ? ' / ' + dados.uf_veiculo : '')
  ].join('<br>');
  atualizarStatus(
    '<b>✅ Tudo preenchido!</b> Confira abaixo e clique em <b>"Enviar Nota"</b> você mesmo.' +
    '<div style="margin-top:7px;font-size:11px;color:#e6f0ff;line-height:1.45;background:rgba(0,0,0,.18);padding:7px 9px;border-radius:7px">' + linhas + '</div>',
    'ok'
  );
}

async function detectarPaginaEExecutar(dados) {
  const url = window.location.href;
  if (url.includes('TelaInicialNFA')) { await etapa_TelaInicial(); return; }
  const visivel = (idp) => [...document.querySelectorAll('input,select')].some(e => e.id && e.id.includes(idp) && e.offsetParent !== null);
  const abaProdutos = visivel('grupoProduto') || visivel('quantidadeProduto') || visivel('nomeProdutoAdmin');
  const abaTransporte = visivel('dataTransporte') || visivel('tipoDeTransporte') || visivel('pesoLiquidoTransporte') || visivel('cpfCnpjTransporte');
  const abaDestinat = visivel('cpfCnpjDestinatario') || visivel('tipoContribuinte') || visivel('nomeRazaoSocialDestinatario');
  const abaEmitente = visivel('inscricaoEstadualEmitente') || visivel('nomeRazaoSocialEmitente');
  const txtPagina = document.body.innerText || '';
  const temResumo = txtPagina.includes('Resumo da Nota');
  const enviarVisivel = [...document.querySelectorAll('input,button')].some(e => /enviar nota|finalizar/i.test(((e.value||'')+(e.textContent||'')).toLowerCase()) && e.offsetParent !== null);
  if (url.includes('ConsultaNFA') && !abaEmitente && !abaDestinat && !abaTransporte && !abaProdutos) {
    /* Depois de enviar, a SEFAZ volta para esta lista. Começar outra nota aqui
       é o contrário do que se quer — a carga já foi emitida, e foi o que
       aconteceu: o robô recomeçou sozinho e alguém teve de apertar PARAR.
       Sem NFA pendente no armazenamento, não há nota nova a fazer. */
    const pend = await new Promise(r => {
      try { chrome.runtime.sendMessage({ action: 'GET_NFA_PENDENTE' }, x => r(x || null)); }
      catch (e) { r(null); }
    });
    if (!pend) {
      definirEtapa('registrar');
      const num = _numeroNFAnaTela();
      atualizarStatus('✅ <b>Nota já registrada.</b>' + (num ? ' Nº ' + num + '.' : '') +
        '<div style="font-size:11px;margin-top:5px">Para emitir outra, volte ao app e toque em <b>Emitir NFA</b> na pesagem.</div>', 'ok');
      return;
    }
    definirEtapa('tipo');
    atualizarStatus('Iniciando nova nota...');
    await wait(1000);
    if (!await clicarPorId('buttonNovaNota')) await clicarBotao('Nova Nota');
    await wait(DELAY); await etapa_TipoNota(dados); return;
  }
  if (abaProdutos) { definirEtapa('produtos'); await etapa_Produtos(dados); }
  else if (abaTransporte) { definirEtapa('transporte'); await etapa_Transporte(dados); }
  else if (abaDestinat) { definirEtapa('destinatario'); await etapa_Destinatario(dados); }
  else if (abaEmitente) { definirEtapa('emitente'); await etapa_Emitente(dados); }
  else if (enviarVisivel || temResumo) { definirEtapa('resumo'); await etapa_Resumo(dados); }
  else { await etapa_Registrar(dados); }   // sem abas de formulário = nota já enviada
}

// ─── EXECUÇÃO ÚNICA ──────────────────────────────────────────────────────────
// Impede DUAS execuções simultâneas (ex.: clicar "Continuar IA" com uma execução
// ainda ativa) — elas se atropelam nos postbacks e o formulário reseta em loop.
async function executarUnico(dados) {
  if (window.__FAV_NFA_EXECUTANDO__) {
    logFAV('Já existe uma execução ativa — não inicio outra.');
    return;
  }
  window.__FAV_NFA_EXECUTANDO__ = true;
  try { await detectarPaginaEExecutar(dados); }
  catch (err) {
    if (err && err.message === 'PARADO_PELO_USUARIO') { atualizarStatus('⛔ Pausada. Clique "Continuar IA" para retomar.', 'aviso'); }
    else { atualizarStatus('❌ ' + err.message, 'erro'); console.error('[FAV NFA] Erro:', err); }
  }
  finally { window.__FAV_NFA_EXECUTANDO__ = false; }
}

// ─── INICIALIZAÇÃO ───────────────────────────────────────────────────────────
(async () => {
  try { if (sessionStorage.getItem('fav_nfa_parar') === '1') window.__FAV_NFA_PARAR__ = true; } catch(e){}
  if (window.__FAV_NFA_PARAR__) { atualizarStatus('⛔ Pausada. Clique "Continuar IA" para retomar.', 'aviso'); return; }
  /* A página recarrega depois do "Enviar Nota". Se o registro tinha ficado
     pendente, o botão de nova tentativa precisa reaparecer já nesta carga. */
  try {
    chrome.runtime.sendMessage({ action: 'TEM_REGISTRO_PENDENTE' }, (r) => {
      if (r && r.pendente) {
        _registroPendente = true;
        logFAV('Há um registro de NFA pendente neste computador');
        atualizarStatus('⚠️ Tem uma nota emitida esperando registro no app.' +
          '<div style="font-size:11px;margin-top:5px">Toque em <b>"↻ Tentar registrar de novo"</b>.</div>', 'aviso');
      }
    });
  } catch (e) {}
  atualizarStatus('🤖 Automação carregada. Procurando dados da NFA...', 'info');
  await wait(1200);
  let dados = (typeof window !== 'undefined' && window.__FAV_NFA_DADOS__) ? window.__FAV_NFA_DADOS__ : null;
  if (!dados) { try { dados = await new Promise((resolve) => { chrome.runtime.sendMessage({ action: 'GET_NFA_PENDENTE' }, (r) => resolve(r || null)); }); } catch (e) { dados = null; } }
  if (!dados) { atualizarStatus('⚠️ Nenhuma NFA pendente. Emita pelo app FAV.', 'aviso'); setTimeout(removerOverlay, 6000); return; }
  _rodarFilaXML('abrir');   // XML que ficou para trás: retoma em segundo plano, sem tomar a tela
  await executarUnico(dados);
})();

} // fim guarda __FAV_NFA_LOADED__
