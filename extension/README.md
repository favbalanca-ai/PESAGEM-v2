# Extensão Chrome — FAV Emissor NFA (SEFAZ-GO)

Extensão de navegador (Chrome desktop) que **preenche automaticamente** a NFA
no portal SEFAZ-GO com os dados enviados pelo app FAV. Espelho versionado do
projeto da extensão (Manifest V3).

## Arquivos
- `manifest.json` — Manifest V3 (v5.7). Permite `storage`, `tabs`, `scripting`;
  host nas páginas `nfw.sefaz.go.gov.br` e `sistemas.sefaz.go.gov.br`;
  `externally_connectable` com `https://favbalanca-ai.github.io/*` (o app fala
  com a extensão por `chrome.runtime.sendMessage`).
- `background.js` — service worker: recebe `INICIAR_NFA` do app, abre a página
  da SEFAZ e injeta o `content.js`; em `processarNFA` envia o PDF emitido ao
  Apps Script (`GAS_URL`).
- `content.js` — automação do formulário (etapas: tipo de nota → emitente →
  destinatário → transporte → produtos → resumo). Tem overlay com
  **Parar / Continuar**. Para nas telas e deixa o **Enviar Nota** para o usuário.
- `popup.html` — popup simples (status + limpar dados pendentes).

## Depois do "Enviar Nota": PDF e XML sozinhos (7.21)
Tudo parte da **chave de acesso de 44 dígitos impressa no próprio PDF** que a
SEFAZ baixa (`notaDoPDF` em `background.js`; o texto do PDF é Flate, aberto com
`DecompressionStream`, sem biblioteca).

1. O PDF baixa. A extensão lê a chave e confere o dígito verificador.
2. O **número da nota** sai da chave (dígitos 26 a 34) — não é mais lido da tela.
3. O arquivo já nasce como `AAAA.MM.DD.PRODUTO.NUMERO.pdf` (o download espera
   até 6 s pela leitura; passando disso, vale o caminho antigo: nome provisório
   e regravação).
4. A nota é registrada no servidor (`processarNFA`) e entra na **fila do XML**
   (`nfa_xml_fila` no `chrome.storage.local`).
5. O painel busca o XML pela chave, sem ir à Consulta NFA: três tentativas logo
   após o registro e de novo a cada vez que o painel abre (até 6 por nota).

Casos de borda:
- **PDF com texto e sem chave válida** não é a nota (a tela do formulário também
  vira PDF): nada vai ao servidor; o painel oferece `🔢 Informar o nº da nota`.
- **PDF que não deu para ler** (outro feitio): vale o número lido na tela.
- **XML de outra nota** (chave diferente da pedida): recusado.
- **`🧾 XMLs da consulta`** (lote): manda só a sessão; o servidor acha a pesagem
  de cada nota pelo número, na aba `NFAs_Emitidas`.

Botões do painel para a nota: `📎 Anexar arquivos da nota (PDF e XML)` — a saída
manual única, lê o número de dentro dos arquivos — e `🧾 XMLs da consulta`.
`↻ Tentar registrar de novo`, `🔢 Informar o nº da nota` e
`🧾 Buscar XML pendente` só aparecem quando há o que resolver.

## Como o app conversa com a extensão
1. App (`confirmarEmissaoNFA`) → `chrome.runtime.sendMessage(extId, {action:'INICIAR_NFA', dados})`.
2. Extensão abre a SEFAZ e preenche os campos com `dados`.
3. Ao concluir, o app faz polling `GET_NFA_CONCLUIDA` e mostra nº da NFA + Drive.

O `extId` é configurável no app via `configurarExtNFA('ID')` (padrão em `getNFAExtId`).

## Textos exatos dos campos (importante)
O cadastro de contrato no app usa os **textos idênticos** aos dropdowns do
SEFAZ (Grupo → Natureza/Operação → Produto → Dispositivo Legal) — ver
`../docs/CAMPOS_PRODUTOS_SEFAZ.md` e `../docs/DISPOSITIVO_LEGAL_SOJA.md`. Assim a
automação seleciona cada opção sem erro de "opção não encontrada".

## Instalar (Chrome desktop)
1. `chrome://extensions` → ativar **Modo do desenvolvedor**.
2. **Carregar sem compactação** → selecionar esta pasta `extension/`.
3. Copiar o **ID** gerado e configurar no app (`configurarExtNFA('ID')`), se diferente do padrão.
4. Ter o **certificado A1** instalado no Chrome/Windows para autenticar na SEFAZ.

> Espelho versionado — alterar aqui não atualiza a extensão instalada; recarregue
> a extensão em `chrome://extensions` após editar.
