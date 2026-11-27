// Adaptado de emissor-nfse-nacional (c) Gabriel Buzzi Venturi, licença MIT. https://github.com/gabrielbuzziv/emissor-nfse-nacional
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'
import { encode } from 'uqr'
import { valorXml as xmlValue } from './dps'

/**
 * Our own rendering of the NFS-e (DANFSe) from the authorized XML, since the government's DANFSe API was
 * switched off. The blocks follow the order and the labels of the official DANFSe, so the document reads the
 * same way. The XML is the legal document; this PDF only presents it, with a QR code to the government's
 * public lookup, where anyone can check it. Every value comes from the XML: what is not there prints as "-".
 */

export const publicLookupUrl = (accessKey: string): string => `https://www.nfse.gov.br/ConsultaPublica/?tpc=1&chave=${accessKey}`

const PAGE = { width: 595.28, height: 841.89, margin: 28 }
const WIDTH = PAGE.width - 2 * PAGE.margin
const COLUMN = WIDTH / 4
const PAD = 3
const BLACK = rgb(0, 0, 0)
const BAND = rgb(0.93, 0.93, 0.93)
const RED = rgb(0.75, 0.1, 0.1)
const LABEL_SIZE = 6
const VALUE_SIZE = 7
const LINE_HEIGHT = 8.2

const OP_SIMPLES: Record<string, string> = {
  '1': 'Não Optante',
  '2': 'Optante - Microempreendedor Individual (MEI)',
  '3': 'Optante - Microempresa ou Empresa de Pequeno Porte (ME/EPP)',
}
const REG_AP_SN: Record<string, string> = {
  '1': 'Regime de apuração dos tributos federais e municipal pelo Simples Nacional',
  '2': 'Regime de apuração dos tributos federais pelo Simples Nacional e ISSQN por fora do Simples Nacional',
  '3': 'Regime de apuração dos tributos federais e municipal por fora do Simples Nacional',
}
const TRIB_ISSQN: Record<string, string> = { '1': 'Operação Tributável', '2': 'Imunidade', '3': 'Exportação de Serviço', '4': 'Não Incidência' }
const RET_ISSQN: Record<string, string> = { '1': 'Não Retido', '2': 'Retido pelo Tomador', '3': 'Retido pelo Intermediário' }
const EMITENTE: Record<string, string> = { '1': 'Prestador', '2': 'Tomador', '3': 'Intermediário' }

/** The part of the XML between `<tag>` and `</tag>`, so fields of the provider and the taker do not mix. */
const section = (xml: string, tag: string): string => xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`))?.[1] ?? ''

const unescapeXml = (text: string): string =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

const field = (xml: string, tag: string): string => unescapeXml(xmlValue(xml, tag) ?? '')

const formatCnpj = (value: string): string => value.replace(/^(\w{2})(\w{3})(\w{3})(\w{4})(\d{2})$/, '$1.$2.$3/$4-$5')
const formatCpf = (value: string): string => value.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')
const formatTaxId = (xml: string): string => {
  const cnpj = field(xml, 'CNPJ')
  if (cnpj) return formatCnpj(cnpj)
  const cpf = field(xml, 'CPF')
  return cpf ? formatCpf(cpf) : field(xml, 'NIF')
}
const formatMoney = (value: string): string =>
  value ? `R$ ${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''
const formatPercent = (value: string): string => (value ? `${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%` : '')
const formatDate = (value: string): string => (value ? value.slice(0, 10).split('-').reverse().join('/') : '')
const formatDateTime = (value: string): string => (value ? `${formatDate(value)} ${value.slice(11, 19)}` : '')
const formatServiceCode = (value: string): string => value.replace(/^(\d{2})(\d{2})(\d{2})$/, '$1.$2.$3')
const formatCep = (value: string): string => value.replace(/^(\d{5})(\d{3})$/, '$1-$2')
const formatIbge = (value: string): string => value.replace(/^(\d{2})(\d{5})$/, '$1.$2')
const formatPhone = (value: string): string =>
  value.replace(/^(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3')
const joinParts = (parts: string[], separator: string): string => parts.filter(Boolean).join(separator)

/** Splits `text` into lines that fit `width` at `size`. */
const wrap = (text: string, font: PDFFont, size: number, width: number): string[] =>
  text.split(/\s+/).reduce<string[]>((lines, word) => {
    const last = lines.at(-1)
    const candidate = last ? `${last} ${word}` : word
    if (last !== undefined && font.widthOfTextAtSize(candidate, size) > width) return [...lines, word]
    return [...lines.slice(0, -1), candidate]
  }, [])

interface Pen {
  page: PDFPage
  regular: PDFFont
  bold: PDFFont
  y: number
}

/** One labelled value. `column` is 0 to 3; `span` is how many columns it takes. */
interface Cell {
  label: string
  value: string
  column: number
  span?: number
}

const rule = (pen: Pen, thickness = 0.5): void => {
  pen.page.drawLine({ start: { x: PAGE.margin, y: pen.y }, end: { x: PAGE.width - PAGE.margin, y: pen.y }, thickness, color: BLACK })
}

/** A row of labelled values on the four-column grid. Missing values print as "-", like the official document. */
const row = (pen: Pen, cells: Cell[]): void => {
  const top = pen.y
  const heights = cells.map(({ label, value, column, span = 1 }) => {
    const x = PAGE.margin + column * COLUMN + PAD
    pen.page.drawText(label, { x, y: top - 7, size: LABEL_SIZE, font: pen.bold, color: BLACK })
    const lines = wrap(value || '-', pen.regular, VALUE_SIZE, span * COLUMN - 2 * PAD)
    lines.forEach((line, index) => pen.page.drawText(line, { x, y: top - 15 - index * LINE_HEIGHT, size: VALUE_SIZE, font: pen.regular, color: BLACK }))
    return 10 + lines.length * LINE_HEIGHT
  })
  pen.y = top - Math.max(...heights)
}

/** Opens a block: a rule, the title on a gray band in the first column and the first cells beside it. */
const block = (pen: Pen, title: string, cells: Cell[] = []): void => {
  rule(pen)
  const top = pen.y
  pen.page.drawRectangle({ x: PAGE.margin, y: top - 12.5, width: COLUMN, height: 12, color: BAND })
  // Long titles shrink to stay inside the band.
  const size = Math.min(7, (7 * (COLUMN - 2 * PAD)) / pen.bold.widthOfTextAtSize(title, 7))
  pen.page.drawText(title, { x: PAGE.margin + PAD, y: top - 9.5, size, font: pen.bold, color: BLACK })
  if (cells.length) row(pen, cells)
  pen.y = Math.min(pen.y, top - 14)
}

/** Free text over the whole width. */
const paragraph = (pen: Pen, text: string, size = VALUE_SIZE): void => {
  for (const line of wrap(text, pen.regular, size, WIDTH - 2 * PAD)) {
    pen.page.drawText(line, { x: PAGE.margin + PAD, y: pen.y - size, size, font: pen.regular, color: BLACK })
    pen.y -= size + 1.5
  }
  pen.y -= 3
}

const centered = (pen: Pen, text: string, y: number, size: number, font: PDFFont, color = BLACK): void => {
  pen.page.drawText(text, { x: (PAGE.width - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color })
}

const drawQr = (page: PDFPage, text: string, x: number, top: number, size: number): void => {
  const { data } = encode(text, { ecc: 'M', border: 0 })
  const cell = size / data.length
  data.forEach((line, lineIndex) =>
    line.forEach((isDark, columnIndex) => {
      if (isDark) page.drawRectangle({ x: x + columnIndex * cell, y: top - (lineIndex + 1) * cell, width: cell, height: cell, color: BLACK })
    }),
  )
}

/** Name, city and address of the provider, the taker or the intermediary, in the official layout. */
const person = (pen: Pen, title: string, xml: string, city: string, cityCode: string, cep: string, address: string, extra: Cell[] = []): void => {
  block(pen, title, [
    { label: 'CNPJ / CPF / NIF', value: formatTaxId(xml), column: 1 },
    { label: 'Indicador Municipal (Inscrição)', value: field(xml, 'IM'), column: 2 },
    { label: 'Telefone', value: formatPhone(field(xml, 'fone')), column: 3 },
  ])
  row(pen, [
    { label: 'Nome / Nome Empresarial', value: field(xml, 'xNome'), column: 0, span: 2 },
    { label: 'Município / Sigla UF', value: city, column: 2 },
    { label: 'Código IBGE / CEP', value: joinParts([formatIbge(cityCode), formatCep(cep)], ' / '), column: 3 },
  ])
  row(pen, [
    { label: 'Endereço', value: address, column: 0, span: 2 },
    { label: 'E-mail', value: field(xml, 'email'), column: 2, span: 2 },
  ])
  if (extra.length) row(pen, extra)
}

export interface DanfseOptions {
  isCanceled?: boolean
  /** "Cidade/UF" for an IBGE code. Without it, cities that the XML only gives by code print as the code. */
  cityName?: (ibgeCode: string) => string
}

export const renderDanfse = async (nfseXml: string, options: DanfseOptions = {}): Promise<Uint8Array> => {
  const pdf = await PDFDocument.create()
  pdf.setTitle('DANFSe - Documento Auxiliar da NFS-e')
  const page = pdf.addPage([PAGE.width, PAGE.height])
  const pen: Pen = { page, regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold), y: PAGE.height - PAGE.margin }
  const cityOf = (code: string): string => (code ? (options.cityName?.(code) ?? code).replace('/', ' / ') : '')

  const accessKey = nfseXml.match(/<infNFSe Id="NFS(\d{50})"/)?.[1] ?? ''
  const dps = section(nfseXml, 'infDPS')
  const emitter = section(nfseXml, 'emit')
  const emitterAddress = section(emitter, 'enderNac')
  const taker = section(dps, 'toma')
  const takerAddress = section(taker, 'end')
  const intermediary = section(dps, 'interm')
  const service = section(dps, 'serv')
  const values = section(dps, 'valores')
  const regime = section(dps, 'regTrib')
  const federal = section(values, 'tribFed')
  const isTest = field(dps, 'tpAmb') === '2'
  const emitterCity = joinParts([field(nfseXml, 'xLocEmi'), field(emitterAddress, 'UF')], ' / ')

  // Header: document name in the middle, city and environment on the right.
  const top = pen.y
  page.drawText('NFS-e', { x: PAGE.margin + PAD, y: top - 20, size: 20, font: pen.bold, color: BLACK })
  page.drawText('Nota Fiscal de Serviço eletrônica', { x: PAGE.margin + PAD, y: top - 30, size: 6.5, font: pen.regular, color: BLACK })
  centered(pen, 'DANFSe', top - 14, 10, pen.bold)
  centered(pen, 'Documento Auxiliar da NFS-e', top - 26, 10, pen.bold)
  const right = PAGE.margin + 3 * COLUMN + PAD
  page.drawText(`Município: ${emitterCity.replace(' / ', ' - ')}`, { x: right, y: top - 11, size: 8, font: pen.regular, color: BLACK })
  page.drawText(`Ambiente Gerador: ${field(nfseXml, 'ambGer') || '-'}`, { x: right, y: top - 20, size: 6, font: pen.regular, color: BLACK })
  page.drawText(`Tipo de Ambiente: ${field(dps, 'tpAmb') || '-'}`, { x: right, y: top - 28, size: 6, font: pen.regular, color: BLACK })
  pen.y = top - 36

  // Identification, with the QR code to the public lookup on the right.
  rule(pen)
  const idTop = pen.y
  page.drawText('CHAVE DE ACESSO DA NFS-e', { x: PAGE.margin + PAD, y: idTop - 9, size: 7, font: pen.bold, color: BLACK })
  page.drawText(accessKey, { x: PAGE.margin + PAD, y: idTop - 18, size: VALUE_SIZE, font: pen.regular, color: BLACK })
  pen.y = idTop - 22
  row(pen, [
    { label: 'NÚMERO DA NFS-e', value: field(nfseXml, 'nNFSe'), column: 0 },
    { label: 'COMPETÊNCIA DA NFS-e', value: formatDate(field(dps, 'dCompet')), column: 1 },
    { label: 'DATA E HORA DA EMISSÃO DA NFS-e', value: formatDateTime(field(nfseXml, 'dhProc')), column: 2 },
  ])
  row(pen, [
    { label: 'NÚMERO DA DPS', value: field(dps, 'nDPS'), column: 0 },
    { label: 'SÉRIE DA DPS', value: field(dps, 'serie').replace(/^0+(?=\d)/, ''), column: 1 },
    { label: 'DATA E HORA DA EMISSÃO DA DPS', value: formatDateTime(field(dps, 'dhEmi')), column: 2 },
  ])
  row(pen, [
    { label: 'EMITENTE DA NFS-e', value: EMITENTE[field(dps, 'tpEmit')] ?? '', column: 0 },
    { label: 'SITUAÇÃO DA NFS-e', value: options.isCanceled ? 'NFS-e Cancelada' : 'NFS-e Gerada', column: 1 },
    { label: 'FINALIDADE', value: '', column: 2 },
  ])
  const qrSize = 46
  const qrX = PAGE.width - PAGE.margin - PAD - qrSize - 28
  drawQr(page, publicLookupUrl(accessKey), qrX, idTop - 5, qrSize)
  wrap(
    'A autenticidade desta NFS-e pode ser verificada pela leitura deste código QR ou pela consulta da chave de acesso no portal nacional da NFS-e',
    pen.regular,
    5.5,
    COLUMN - 2 * PAD,
  ).forEach((line, index) => page.drawText(line, { x: right, y: idTop - qrSize - 13 - index * 6.5, size: 5.5, font: pen.regular, color: BLACK }))
  pen.y = Math.min(pen.y, idTop - qrSize - 13 - 3 * 6.5)

  person(
    pen,
    'PRESTADOR / FORNECEDOR',
    emitter,
    emitterCity,
    field(emitterAddress, 'cMun'),
    field(emitterAddress, 'CEP'),
    joinParts([field(emitterAddress, 'xLgr'), field(emitterAddress, 'nro'), field(emitterAddress, 'xCpl'), field(emitterAddress, 'xBairro')], ', '),
    [
      { label: 'Simples Nacional na Data de Competência', value: OP_SIMPLES[field(regime, 'opSimpNac')] ?? '', column: 0, span: 2 },
      { label: 'Regime de Apuração Tributária pelo SN', value: REG_AP_SN[field(regime, 'regApTribSN')] ?? '', column: 2, span: 2 },
    ],
  )

  if (taker) {
    person(
      pen,
      'TOMADOR / ADQUIRENTE',
      taker,
      cityOf(field(takerAddress, 'cMun')),
      field(takerAddress, 'cMun'),
      field(takerAddress, 'CEP'),
      joinParts([field(takerAddress, 'xLgr'), field(takerAddress, 'nro'), field(takerAddress, 'xCpl'), field(takerAddress, 'xBairro')], ', '),
    )
  } else {
    rule(pen)
    centered(pen, 'TOMADOR / ADQUIRENTE NÃO IDENTIFICADO NA NFS-e', pen.y - 8.5, 7, pen.regular)
    pen.y -= 11
  }
  rule(pen)
  centered(pen, 'DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e', pen.y - 8.5, 7, pen.regular)
  pen.y -= 11
  rule(pen)
  centered(pen, intermediary ? `INTERMEDIÁRIO DA OPERAÇÃO: ${field(intermediary, 'xNome')} - ${formatTaxId(intermediary)}` : 'INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e', pen.y - 8.5, 7, pen.regular)
  pen.y -= 11

  block(pen, 'SERVIÇO PRESTADO', [
    { label: 'Código de Tributação Nacional/Municipal', value: `${formatServiceCode(field(service, 'cTribNac'))} / ${field(service, 'cTribMun') || '-'}`, column: 1 },
    { label: 'Código da NBS', value: field(service, 'cNBS'), column: 2 },
    { label: 'Local da Prestação / Sigla UF / País', value: cityOf(field(service, 'cLocPrestacao')) || field(nfseXml, 'xLocPrestacao'), column: 3 },
  ])
  pen.y -= 2
  paragraph(pen, field(nfseXml, 'xTribNac') || '-')
  page.drawText('Descrição do Serviço', { x: PAGE.margin + PAD, y: pen.y - 6, size: LABEL_SIZE, font: pen.bold, color: BLACK })
  pen.y -= 8
  paragraph(pen, field(service, 'xDescServ') || '-')

  block(pen, 'TRIBUTAÇÃO MUNICIPAL (ISSQN)', [
    { label: 'Tipo de Tributação do ISSQN', value: TRIB_ISSQN[field(values, 'tribISSQN')] ?? '', column: 1 },
    { label: 'Município / Sigla UF / País de Incidência do ISSQN', value: cityOf(field(nfseXml, 'cLocIncid')) || field(nfseXml, 'xLocIncid'), column: 2, span: 2 },
  ])
  row(pen, [
    { label: 'BC ISSQN', value: formatMoney(field(nfseXml, 'vBC')), column: 0 },
    { label: 'Alíquota Aplicada', value: formatPercent(field(nfseXml, 'pAliqAplic')), column: 1 },
    { label: 'Retenção do ISSQN', value: RET_ISSQN[field(values, 'tpRetISSQN')] ?? '', column: 2 },
    { label: 'ISSQN Apurado', value: formatMoney(field(nfseXml, 'vISSQN')), column: 3 },
  ])

  block(pen, 'TRIBUTAÇÃO FEDERAL (EXCETO CBS)', [
    { label: 'IRRF', value: formatMoney(field(federal, 'vRetIRRF')), column: 1 },
    { label: 'Contribuição Previdenciária - Retida', value: formatMoney(field(federal, 'vRetCP')), column: 2 },
    { label: 'Contribuições Sociais - Retidas', value: formatMoney(field(federal, 'vRetCSLL')), column: 3 },
  ])
  row(pen, [
    { label: 'PIS - Débito Apuração Própria', value: formatMoney(field(federal, 'vPis')), column: 0 },
    { label: 'COFINS - Débito Apuração Própria', value: formatMoney(field(federal, 'vCofins')), column: 1 },
  ])

  block(pen, 'VALOR TOTAL DA NFS-e', [
    { label: 'VALOR DA OPERAÇÃO / SERVIÇO', value: formatMoney(field(values, 'vServ')), column: 1 },
    { label: 'Desconto Incondicionado', value: formatMoney(field(values, 'vDescIncond')), column: 2 },
    { label: 'Desconto Condicionado', value: formatMoney(field(values, 'vDescCond')), column: 3 },
  ])
  row(pen, [
    { label: 'Total das Retenções (ISSQN / Federais)', value: formatMoney(field(nfseXml, 'vTotalRet')), column: 0 },
    { label: 'VALOR LÍQUIDO DA NFS-e', value: formatMoney(field(nfseXml, 'vLiq')), column: 1 },
  ])

  block(pen, 'INFORMAÇÕES COMPLEMENTARES')
  pen.y -= 4
  const simplesRate = field(values, 'pTotTribSN')
  paragraph(
    pen,
    simplesRate
      ? `Totais aproximados dos Tributos cfe. Lei nº 12.741/2012: ${formatPercent(simplesRate)} do Simples Nacional.`
      : 'Totais aproximados dos Tributos cfe. Lei nº 12.741/2012: Federais: -; Estaduais: -; Municipais: -;',
  )
  const info = field(dps, 'xInfComp')
  if (info) paragraph(pen, info)
  pen.y -= 4

  if (options.isCanceled) {
    centered(pen, 'NFS-e CANCELADA', pen.y - 22, 16, pen.bold, RED)
    pen.y -= 30
  }
  if (isTest) {
    centered(pen, 'NFS-e SEM VALIDADE JURÍDICA', pen.y - 22, 16, pen.bold, RED)
    centered(pen, 'Emitida no ambiente de testes (produção restrita)', pen.y - 34, 8, pen.regular, RED)
    pen.y -= 42
  }

  // Footer and frame.
  const bottom = PAGE.margin
  pen.y = bottom + 34
  rule(pen)
  row(pen, [
    { label: 'DATA CIENTIFICAÇÃO:', value: ' ', column: 0 },
    { label: 'IDENTIFICAÇÃO E ASSINATURA', value: ' ', column: 1 },
    { label: 'Nº NFS-e / CHAVE NFS-e', value: `${field(nfseXml, 'nNFSe')} / ${accessKey}`, column: 2, span: 2 },
  ])
  page.drawLine({ start: { x: PAGE.margin + COLUMN, y: bottom + 34 }, end: { x: PAGE.margin + COLUMN, y: bottom + 10 }, thickness: 0.5, color: BLACK })
  page.drawLine({ start: { x: PAGE.margin + 2 * COLUMN, y: bottom + 34 }, end: { x: PAGE.margin + 2 * COLUMN, y: bottom + 10 }, thickness: 0.5, color: BLACK })
  pen.y = bottom + 10
  rule(pen)
  page.drawText('Representação da NFS-e gerada a partir do XML autorizado pelo Sistema Nacional NFS-e. O documento fiscal é o XML; confira pela chave de acesso ou pelo código QR.', {
    x: PAGE.margin + PAD,
    y: bottom + 3,
    size: 5,
    font: pen.regular,
    color: BLACK,
  })
  page.drawRectangle({ x: PAGE.margin, y: bottom, width: WIDTH, height: PAGE.height - 2 * PAGE.margin, borderColor: BLACK, borderWidth: 0.8 })
  return pdf.save()
}
