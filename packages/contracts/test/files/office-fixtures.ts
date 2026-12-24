// Invented office files for the extractor tests (ADR-0025 §5 and §12), built here from readable XML so a reviewer can
// read every word they hold. No real document is in the repository. The words are made up; no person is named.
//
// To open them in an office program:  node --import tsx packages/contracts/test/files/office-fixtures.ts <empty folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeZip, type ZipEntry } from './zip-writer.js';

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

export const TYPES = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  docm: 'application/vnd.ms-word.document.macroEnabled.main+xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  xlsb: 'application/vnd.ms-excel.sheet.binary.macroEnabled.main',
} as const;

export interface Rel {
  id: string;
  /** The last segment of the relationship type, e.g. "styles". */
  type: string;
  target: string;
  external?: boolean;
}

export function relsXml(rels: Rel[], base = `${OFFICE_RELS}/`): string {
  const lines = rels.map(
    r => `<Relationship Id="${r.id}" Type="${r.type.includes('://') ? r.type : base + r.type}" Target="${r.target}"${r.external ? ' TargetMode="External"' : ''}/>`,
  );
  return `${XML_HEAD}<Relationships xmlns="${PKG_RELS}">${lines.join('')}</Relationships>`;
}

export function contentTypesXml(overrides: Record<string, string>, defaults: Record<string, string> = {}): string {
  const all = { rels: 'application/vnd.openxmlformats-package.relationships+xml', xml: 'application/xml', ...defaults };
  return (
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    Object.entries(all).map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`).join('') +
    Object.entries(overrides).map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join('') +
    '</Types>'
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Word

const W_ROOT_NS =
  `xmlns:w="${W_NS}" xmlns:r="${OFFICE_RELS}" xmlns:mc="${MC_NS}" xmlns:a="${A_NS}" ` +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:v="urn:schemas-microsoft-com:vml"';

export interface DocxOptions {
  /** The inside of w:body. */
  body: string;
  /** The inside of w:styles. */
  styles?: string;
  footnotes?: string;
  endnotes?: string;
  comments?: string;
  /** The main part's content type (a .docm's differs). */
  mainType?: string;
  /** More relationships of the document. */
  documentRels?: Rel[];
  /** Relationships of word/settings.xml (a remote template lives there). */
  settingsRels?: Rel[];
  /** More entries, as they are, after the usual ones. */
  extra?: ZipEntry[];
  /** More content-type overrides. */
  overrides?: Record<string, string>;
  /** Replaces the document part's bytes (for encodings and hostile parts). */
  documentBytes?: Uint8Array | string;
  /** What the file states about itself (docProps/core.xml). */
  core?: { title?: string; creator?: string; created?: string; modified?: string };
}

const CORE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';

/** docProps/core.xml with the properties given. */
export function coreXml(core: NonNullable<DocxOptions['core']>): string {
  const field = (tag: string, value: string | undefined, attrs = '') => (value === undefined ? '' : `<${tag}${attrs}>${value}</${tag}>`);
  return (
    `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    field('dc:title', core.title) +
    field('dc:creator', core.creator) +
    field('dcterms:created', core.created, ' xsi:type="dcterms:W3CDTF"') +
    field('dcterms:modified', core.modified, ' xsi:type="dcterms:W3CDTF"') +
    '</cp:coreProperties>'
  );
}

const wordPart = (root: string, inside: string) => `${XML_HEAD}<w:${root} ${W_ROOT_NS}>${inside}</w:${root}>`;

export function docx(options: DocxOptions): Buffer {
  const overrides: Record<string, string> = { '/word/document.xml': options.mainType ?? TYPES.docx, ...options.overrides };
  const documentRels: Rel[] = [...(options.documentRels ?? [])];
  const entries: ZipEntry[] = [];
  const add = (name: string, data: string | Uint8Array) => entries.push({ name, data, deflate: true });
  const optional: Array<[keyof DocxOptions, string, string, string]> = [
    ['styles', 'styles', 'styles', 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml'],
    ['footnotes', 'footnotes', 'footnotes', 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml'],
    ['endnotes', 'endnotes', 'endnotes', 'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml'],
    ['comments', 'comments', 'comments', 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml'],
  ];
  for (const [key, root, type, contentType] of optional) {
    const inside = options[key];
    if (typeof inside !== 'string') continue;
    add(`word/${root}.xml`, wordPart(root, inside));
    overrides[`/word/${root}.xml`] = contentType;
    documentRels.push({ id: `rId${documentRels.length + 100}`, type, target: `${root}.xml` });
  }
  if (options.settingsRels) {
    add('word/settings.xml', wordPart('settings', '<w:attachedTemplate r:id="rId1"/>'));
    add('word/_rels/settings.xml.rels', relsXml(options.settingsRels));
    overrides['/word/settings.xml'] = 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml';
    documentRels.push({ id: `rId${documentRels.length + 100}`, type: 'settings', target: 'settings.xml' });
  }
  const packageRels: Rel[] = [{ id: 'rId1', type: 'officeDocument', target: 'word/document.xml' }];
  if (options.core) {
    add('docProps/core.xml', coreXml(options.core));
    overrides['/docProps/core.xml'] = 'application/vnd.openxmlformats-package.core-properties+xml';
    packageRels.push({ id: 'rId2', type: CORE_RELS, target: 'docProps/core.xml' });
  }
  return makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml(overrides, { png: 'image/png', bin: 'application/vnd.ms-office.vbaProject' }), deflate: true },
    { name: '_rels/.rels', data: relsXml(packageRels), deflate: true },
    { name: 'word/document.xml', data: options.documentBytes ?? wordPart('document', `<w:body>${options.body}</w:body>`), deflate: true },
    { name: 'word/_rels/document.xml.rels', data: relsXml(documentRels), deflate: true },
    ...entries,
    ...(options.extra ?? []),
  ]);
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inside: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inside}</w:p>`;
const cell = (...paragraphs: string[]) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraphs.map(t => para(t ? run(t) : '')).join('')}</w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;

/** A text box drawn in a paragraph, as Word 2010 and later write it: the shape, and a VML copy for older readers. */
const textBox = (text: string) =>
  '<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph">' +
  '<wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="1828800" cy="457200"/><wp:wrapSquare wrapText="bothSides"/>' +
  '<wp:docPr id="1" name="Text Box 1"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/><wps:txbx><w:txbxContent>${para(run(text))}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
  '</a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape style="width:144pt;height:36pt">' +
  `<v:textbox><w:txbxContent>${para(run(text))}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;

export const WORD_STYLES =
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  // A heading style whose id is not English, as in a French copy of Word: its name is still "heading 1".
  '<w:style w:type="paragraph" w:styleId="Titre1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
  // A style of the writer's own, based on Heading 2: a heading of level 2 too.
  '<w:style w:type="paragraph" w:styleId="PlotHeading"><w:name w:val="Plot heading"/><w:basedOn w:val="Heading2"/></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/></w:style>';

/** The Word fixture: an allotment society's spring notes, with most of what a Word file can hold. */
export function wordFixture(): Buffer {
  const body = [
    para(run('Spring planting'), 'Titre1'),
    para(`${run('The society meets on ')}<w:r><w:rPr><w:b/></w:rPr><w:t>Saturday</w:t></w:r>${run(' at the north gate.')}<w:r><w:footnoteReference w:id="1"/></w:r>`),
    para(''),
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run('Bring gloves')}</w:p>`,
    para(`${run('Bring seeds')}<w:r><w:br/></w:r>${run('(any kind)')}`),
    para(run('Plot prices'), 'PlotHeading'),
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      row(cell('Plot'), cell('Size'), cell('Price')) +
      row(cell('A'), cell('10 m²'), cell('4.50')) +
      row(cell('B'), cell(''), cell('6.00')) +
      row(cell('Shared', 'with a shed'), cell(''), cell('')) +
      '</w:tbl>',
    `<w:p>${run('Prices ')}<w:ins w:id="2" w:author="Editor" w:date="2026-03-01T10:00:00Z">${run('include water')}</w:ins>` +
      `<w:del w:id="3" w:author="Editor" w:date="2026-03-01T10:00:00Z"><w:r><w:delText>exclude water</w:delText></w:r></w:del>${run('.')}` +
      '<w:commentRangeStart w:id="0"/><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>',
    // A heading by the paragraph's own outline level.
    `<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>${run('Contacts')}</w:p>`,
    // Heading 2's style, but the paragraph says "body text": not a heading.
    `<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:outlineLvl w:val="9"/></w:pPr>${run('Not a heading after all')}</w:p>`,
    // Was a heading before a tracked change of style: only what it is now counts.
    `<w:p><w:pPr><w:pStyle w:val="Normal"/><w:pPrChange w:id="4" w:author="Editor" w:date="2026-03-01T10:00:00Z"><w:pPr><w:pStyle w:val="Titre1"/></w:pPr></w:pPrChange></w:pPr>${run('Once a heading')}</w:p>`,
    para(
      `${run('Call the secretary: ')}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> HYPERLINK "https://example.invalid/society" </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('the society page')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
    ),
    para(`${textBox('Notice board: the water is off in March')}${run('See the board.')}`),
    para(
      `${run('Name: ')}<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/><w:enabled/></w:ffData></w:fldChar></w:r>` +
        `<w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('typed into the form')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
    ),
    para('<m:oMathPara><m:oMath><m:r><m:t>a+b=c</m:t></m:r></m:oMath></m:oMathPara>'),
    para(`${run('Plot A')}<w:r><w:tab/></w:r>${run('paid')}<w:r><w:rPr><w:vanish/></w:rPr><w:t xml:space="preserve"> (hidden note)</w:t></w:r>`),
    '<w:sectPr><w:headerReference w:type="default" r:id="rId50"/><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>',
  ].join('');
  return docx({
    body,
    styles: WORD_STYLES,
    core: { title: 'Spring notes', creator: 'Society secretary', created: '2026-03-01T09:00:00Z', modified: '2026-03-02T10:30:00' },
    footnotes:
      '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
      '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
      `<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(' Members only.')}</w:p></w:footnote>`,
    comments: `<w:comment w:id="0" w:author="Treasurer" w:initials="T"><w:p><w:r><w:annotationRef/></w:r>${run('Check the price with the treasurer.')}</w:p></w:comment>`,
    documentRels: [
      { id: 'rId50', type: 'header', target: 'header1.xml' },
      { id: 'rId51', type: 'image', target: 'media/image1.png' },
    ],
    overrides: { '/word/header1.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml' },
    extra: [
      { name: 'word/header1.xml', data: wordPart('hdr', para(run('Allotment society'))), deflate: true },
      { name: 'word/media/image1.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
    ],
  });
}

/** The text the Word fixture's extractor version 1 gives, block by block. */
export const WORD_FIXTURE_BLOCKS = [
  'Spring planting',
  'The society meets on Saturday at the north gate.',
  'Bring gloves',
  'Bring seeds\n(any kind)',
  'Plot prices',
  'Plot\tSize\tPrice',
  'A\t10 m²\t4.50',
  'B\t\t6.00',
  'Shared with a shed',
  'Prices include water.',
  'Contacts',
  'Not a heading after all',
  'Once a heading',
  'Call the secretary: the society page',
  'See the board.',
  'Notice board: the water is off in March',
  'Name: ',
  'a+b=c',
  'Plot A\tpaid (hidden note)',
  ' Members only.',
  'Check the price with the treasurer.',
];

/**
 * A macro-enabled Word file that names a remote template, links a picture and embeds a workbook (ADR-0025 §12 test 11).
 * The template and the picture are at `remote` (a test that watches for connections gives an address of its own).
 */
export function wordWithMacrosFixture(remote = 'https://example.invalid'): Buffer {
  return docx({
    mainType: TYPES.docm,
    body: para(run('Planting rota for the season.')) + para(`<w:r><w:object><v:shape style="width:60pt;height:40pt"/></w:object></w:r>`),
    settingsRels: [{ id: 'rId1', type: 'attachedTemplate', target: `${remote}/templates/rota.dotm`, external: true }],
    documentRels: [
      { id: 'rId60', type: 'image', target: `${remote}/pictures/plot-map.png`, external: true },
      { id: 'rId61', type: 'package', target: 'embeddings/Microsoft_Excel_Worksheet.xlsx' },
      { id: 'rId62', type: 'vbaProject', target: 'vbaProject.bin' },
    ],
    overrides: { '/word/vbaProject.bin': 'application/vnd.ms-office.vbaProject' },
    extra: [
      // Stored with a compression method nobody reads: opening either one would fail the whole file as damaged.
      { name: 'word/vbaProject.bin', data: 'Attribute VB_Name = "NeverRun"', method: 99 },
      { name: 'word/embeddings/Microsoft_Excel_Worksheet.xlsx', data: 'PK nested workbook, never opened', method: 99 },
    ],
  });
}

// ---------------------------------------------------------------------------------------------------------------
// PowerPoint

const P_ROOT_NS = `xmlns:a="${A_NS}" xmlns:r="${OFFICE_RELS}" xmlns:p="${P_NS}" xmlns:mc="${MC_NS}"`;

export interface SlideSpec {
  /** The inside of p:spTree, after its group properties. */
  shapes: string;
  hidden?: boolean;
  /** The inside of the notes page's p:spTree. */
  notes?: string;
  /** More relationships of the slide. */
  rels?: Rel[];
}

const slidePart = (root: 'sld' | 'notes', shapes: string, hidden = false) =>
  `${XML_HEAD}<p:${root} ${P_ROOT_NS}${hidden ? ' show="0"' : ''}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
  `<p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:${root}>`;

export function shape(id: number, paragraphs: string[], placeholder?: string): string {
  const ph = placeholder ? `<p:ph type="${placeholder}"/>` : '';
  const body = paragraphs.map(p => `<a:p>${p}</a:p>`).join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

export const aRun = (text: string) => `<a:r><a:rPr lang="en-GB"/><a:t>${text}</a:t></a:r>`;

/**
 * A presentation whose slide list sets the order: `order[i]` is the file number (slideN.xml) of slide i + 1.
 */
export function pptx(slides: SlideSpec[], order = slides.map((_, i) => i + 1), options: { mainType?: string; extra?: ZipEntry[] } = {}): Buffer {
  const overrides: Record<string, string> = { '/ppt/presentation.xml': options.mainType ?? TYPES.pptx };
  const entries: ZipEntry[] = [];
  const presRels: Rel[] = [];
  slides.forEach((slide, i) => {
    const n = i + 1;
    overrides[`/ppt/slides/slide${n}.xml`] = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';
    entries.push({ name: `ppt/slides/slide${n}.xml`, data: slidePart('sld', slide.shapes, slide.hidden), deflate: true });
    const rels: Rel[] = [...(slide.rels ?? [])];
    if (slide.notes !== undefined) {
      overrides[`/ppt/notesSlides/notesSlide${n}.xml`] = 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml';
      entries.push({ name: `ppt/notesSlides/notesSlide${n}.xml`, data: slidePart('notes', slide.notes), deflate: true });
      rels.push({ id: 'rId90', type: 'notesSlide', target: `../notesSlides/notesSlide${n}.xml` });
    }
    entries.push({ name: `ppt/slides/_rels/slide${n}.xml.rels`, data: relsXml(rels), deflate: true });
    presRels.push({ id: `rId${n + 1}`, type: 'slide', target: `slides/slide${n}.xml` });
  });
  const list = order.map((file, i) => `<p:sldId id="${256 + i}" r:id="rId${file + 1}"/>`).join('');
  return makeZip([
    { name: '[Content_Types].xml', data: contentTypesXml(overrides, { png: 'image/png' }), deflate: true },
    { name: '_rels/.rels', data: relsXml([{ id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' }]), deflate: true },
    {
      name: 'ppt/presentation.xml',
      data: `${XML_HEAD}<p:presentation ${P_ROOT_NS}><p:sldIdLst>${list}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
      deflate: true,
    },
    { name: 'ppt/_rels/presentation.xml.rels', data: relsXml(presRels), deflate: true },
    ...entries,
    ...(options.extra ?? []),
  ]);
}

const picture = (id: number) =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId20"/></p:blipFill><p:spPr/></p:pic>`;

const tableFrame = (rows: string[][]) =>
  '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="30" name="Table 30"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid><a:gridCol w="1000"/><a:gridCol w="1000"/></a:tblGrid>' +
  rows.map(cells => `<a:tr h="300">${cells.map(c => `<a:tc><a:txBody><a:bodyPr/><a:p>${c ? aRun(c) : ''}</a:p></a:txBody></a:tc>`).join('')}</a:tr>`).join('') +
  '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';

/** The PowerPoint fixture: a seed swap, three slides, the second with notes, the last a hidden picture. */
export function slidesFixture(): Buffer {
  const first: SlideSpec = { shapes: shape(2, [aRun('Seed swap 2027')], 'ctrTitle') + shape(3, [aRun('Village hall, 10:00')], 'subTitle') };
  const second: SlideSpec = {
    shapes:
      shape(2, [aRun('What to bring')], 'title') +
      shape(3, [aRun('Labelled seed packets'), aRun('A pen'), '<a:pPr/><a:endParaRPr/>', `${aRun('Swap rules:')}<a:br/>${aRun('one for one')}`], 'body') +
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="10" name="Group 10"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shape(11, [aRun('Ask at the desk')])}</p:grpSp>` +
      tableFrame([['Seed', 'Packets'], ['Beans', '12'], ['Kale', '']]) +
      `<mc:AlternateContent><mc:Choice Requires="p14">${shape(40, [aRun('Map on the wall')])}</mc:Choice><mc:Fallback>${shape(41, [aRun('Map on the wall')])}</mc:Fallback></mc:AlternateContent>`,
    notes:
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image"/><p:cNvSpPr/><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>` +
      shape(3, [aRun('Mention the tea rota.')], 'body') +
      shape(4, ['<a:fld id="{00000000-0000-0000-0000-000000000001}" type="slidenum"><a:t>2</a:t></a:fld>'], 'sldNum'),
  };
  const third: SlideSpec = { shapes: picture(5), hidden: true, rels: [{ id: 'rId20', type: 'image', target: '../media/image1.png' }] };
  // The files are numbered in another order than the slide list: slide1.xml, slide3.xml, slide2.xml.
  return pptx([first, third, second], [1, 3, 2], { extra: [{ name: 'ppt/media/image1.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }] });
}

/** The text the PowerPoint fixture's extractor version 1 gives, per part. */
export const SLIDES_FIXTURE_PARTS = [
  { kind: 'slide', number: 1, text: 'Seed swap 2027\n\nVillage hall, 10:00' },
  {
    kind: 'slide',
    number: 2,
    text: 'What to bring\n\nLabelled seed packets\nA pen\nSwap rules:\none for one\n\nAsk at the desk\n\nSeed\tPackets\nBeans\t12\nKale\n\nMap on the wall',
  },
  { kind: 'notes', number: 2, text: 'Mention the tea rota.' },
  { kind: 'slide', number: 3, text: '' },
] as const;

// ---------------------------------------------------------------------------------------------------------------

/** Writes every fixture to a folder, to open them in an office program. */
export function writeFixtures(folder: string): string[] {
  mkdirSync(folder, { recursive: true });
  const files: Array<[string, Buffer]> = [
    ['allotment-notes.docx', wordFixture()],
    ['planting-rota.docm', wordWithMacrosFixture()],
    ['seed-swap.pptx', slidesFixture()],
  ];
  for (const [name, bytes] of files) writeFileSync(join(folder, name), bytes);
  return files.map(([name]) => name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) throw new Error('Give an empty folder to write the fixtures to');
  console.log(writeFixtures(folder).join('\n'));
}
