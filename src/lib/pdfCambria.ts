/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// PDFs that name the Cambria font without carrying it (the ERP's Material
// Receiving Report and other report exports). A phone has no Cambria, so:
//  - some lines are written as Cambria's own glyph numbers, not as letters,
//    and any other font shows them as boxes and odd signs. Each number is told
//    which letter it is (a ToUnicode map) before pdf.js reads the file;
//  - Caladea, a free font with exactly Cambria's letter widths, stands in for
//    it, so the spacing is right. A computer that has Cambria uses its own.
// Only the bytes about to be shown are changed, never the file in the chat.

import regular from '../assets/fonts/caladea/caladea-latin-400-normal.woff2?url';
import italic from '../assets/fonts/caladea/caladea-latin-400-italic.woff2?url';
import bold from '../assets/fonts/caladea/caladea-latin-700-normal.woff2?url';
import boldItalic from '../assets/fonts/caladea/caladea-latin-700-italic.woff2?url';

// Cambria's glyph numbers: [first number, the letters from there on]. Upright
// styles; from ITALIC_FROM the italic ones sit 4 higher.
const ITALIC_FROM = 816;
const GLYPHS: [number, string][] = [
  [3, ' ABCDEFGHIJKLMNOPQRSTUVW'],
  [27, 'XYZ\u00c0\u00c1\u00c2\u00c3\u00c4\u0100\u0102\u00c5\u01fa\u0104\u00c6\u01fc\u0106\u0108\u010c\u010a\u00c7\u010e\u0110\u00c8\u00c9'],
  [51, '\u00ca\u011a\u00cb\u0112\u0114\u0116\u0118\u011c\u011e\u0120\u0122\u0124\u0126\u00cc\u00cd\u00ce\u0128\u00cf\u012a\u012c\u0130\u012e\u0132\u0134'],
  [75, '\u0136\u0139\u013d\u013b\u0141\u013f\u0143\u0147\u00d1\u0145\u00d2\u00d3\u00d4\u00d5\u00d6\u014c\u014e\u0150\u00d8\u01fe\u0152\u0154\u0158\u0156'],
  [99, '\u015a\u015c\u0160\u015e\u0218\u0164\u021a\u0166\u00d9\u00da\u00db\u0168\u00dc\u016a\u016c\u016e\u0170\u0172\u1e80\u1e82\u0174\u1e84\u1ef2\u00dd'],
  [123, '\u0176\u0178\u0179\u017d\u017b\u014a\u00d0\u00deabcdefghijklmnop'],
  [147, 'qrstuvwxyz\u00e0\u00e1\u00e2\u00e3\u00e4\u0101\u0103\u00e5\u01fb\u0105\u00e6\u01fd\u0107\u0109'],
  [171, '\u010d\u010b\u00e7\u010f\u0111\u00e8\u00e9\u00ea\u011b\u00eb\u0113\u0115\u0117\u0119\u011d\u011f\u0121\u0123\u0125\u0127\u00ec\u00ed\u00ee\u0129'],
  [195, '\u00ef\u012b\u012d\u012f\u0131\u0133\u0135\u0137\u0138\u013a\u013e\u013c\u0142\u0140\u0144\u0148\u00f1\u0146\u0149\u00f2\u00f3\u00f4\u00f5\u00f6'],
  [219, '\u014d\u014f\u0151\u00f8\u01ff\u0153\u0155\u0159\u0157\u015b\u015d\u0161\u015f\u0219\u00df\u017f\u0165\u021b\u0167\u00f9\u00fa\u00fb\u0169\u00fc'],
  [243, '\u016b\u016d\u016f\u0171\u0173\u1e81\u1e83\u0175\u1e85\u1ef3\u00fd\u0177\u00ff\u017a\u017e\u017c\u014b\u00f0\u00fe'],
  [397, '\u2071'],
  [402, '\u207f'],
  [417, '\ufb00'],
  [420, '\ufb01\ufb03'],
  [426, '\ufb02\ufb04&'],
  [430, '`'],
  [432, '\u0300'],
  [434, '\u00b4'],
  [436, '\u0301'],
  [438, '\u02c6'],
  [440, '\u0302'],
  [442, '\u02c7'],
  [444, '\u030c'],
  [446, '\u0315\u02dc'],
  [449, '\u0303'],
  [451, '\u00a8'],
  [453, '\u0308'],
  [455, '\u00af'],
  [457, '\u0304'],
  [459, '\u02d8'],
  [461, '\u0306'],
  [463, '\u02da'],
  [465, '\u030a'],
  [467, '\u02dd'],
  [469, '\u030b'],
  [471, '\u02d9'],
  [473, '\u0307'],
  [475, '\u00b8\u0327\u02db\u0328\u0326\u0312,;:.\u2026-'],
  [488, '!\u00a1'],
  [491, '?\u00bf'],
  [494, '\u2018\u2019'],
  [498, '\u201c\u201d'],
  [502, '\u201a\u201e\u2039\u203a'],
  [508, '\u00ab\u00bb'],
  [512, '/|\u2013'],
  [516, '\u2014'],
  [518, '\u2015'],
  [520, '\u2022\u00b7'],
  [523, '()'],
  [527, '[]'],
  [531, '{}'],
  [535, '*\u2020\u2021\u00a7\u00b6\u0391\u0392\u0393\u0394\u0395\u0396\u0397\u0398\u0399\u039a\u039b\u039c\u039d\u039e\u039f\u03a0\u03a1\u03a3\u03a4'],
  [559, '\u03a5\u03a6\u03a7\u03a8\u03a9\u0386\u0388\u0389\u038a\u03aa\u038c\u038e\u03ab\u038f\u03b1\u03b2'],
  [576, '\u03b3\u03b4\u03b5\u03b6\u03b7\u03b8'],
  [583, '\u03b9\u03ba\u03bb\u03bc\u03bd\u03be\u03bf\u03c0\u03c1\u03c3\u03c2\u03c4\u03c5\u03c6'],
  [598, '\u03c7\u03c8\u03c9\u03ac\u03ad\u03ae\u03af\u03ca\u0390\u03cc\u03cd\u03cb\u03b0\u03ce'],
  [645, '\u0384'],
  [647, '\u0385\u0344\u0387'],
  [652, '\u037e\u0374\u0375\u0410\u0411\u0412\u0413\u0414\u0415\u0416\u0417\u0418\u0419\u041a\u041b\u041c\u041d\u041e\u041f\u0420\u0421\u0422\u0423\u0424'],
  [676, '\u0425\u0426\u0427\u0428\u0429\u042a\u042b\u042c\u042d\u042e\u042f\u0403\u0490\u0402\u0404\u0405\u0400\u0401\u0406\u0407\u0408\u040d\u040c\u0409'],
  [700, '\u040a\u040b\u040e\u040f\u0462\u0472\u0474\u0430\u0431\u0432\u0433\u0434\u0435\u0436\u0437\u0438\u0439\u043a\u043b\u043c\u043d\u043e\u043f\u0440'],
  [724, '\u0441\u0442\u0443\u0444\u0445\u0446\u0447\u0448\u0449\u044a\u044b\u044c\u044d\u044e\u044f\u0453\u0491\u0452\u0454\u0455\u0450\u0451\u0456\u0457'],
  [748, '\u0458\u045d\u045c\u0459\u045a\u045b\u045e\u045f\u0463\u0473\u0475'],
  [816, '^~\u00a6\\_\'"@'],
  [825, '\u00a9\u00ae\u2122\u212e\u00a4'],
  [832, '\u20ac'],
  [836, '$'],
  [838, '\u00a2'],
  [841, '\u00a3'],
  [846, '\u00a5'],
  [848, '\u00aa\u00ba\u2116#'],
  [882, '0123456789\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079\u207a\u207b\u207c\u207d'],
  [906, '\u207e\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089\u208a\u208b\u208c\u208d\u208e'],
  [932, '\u2044\u00bc\u00bd\u00be%\u2030+\u2212\u00b1\u00d7\u2219\u00f7\u2215=\u2260\u2248<>\u2264\u2265\u00ac\u00b0\u2113\u221e'],
  [956, '\u2202\u222b\u221a\u2206\u2126'],
];

const hex = (n: number) => n.toString(16).padStart(4, '0').toUpperCase();

function toUnicodeMap(isItalic: boolean): string {
  const rows: string[] = [];
  for (const [first, letters] of GLYPHS) {
    for (let i = 0; i < letters.length; i++) {
      const glyph = first + i;
      rows.push(`<${hex(isItalic && glyph >= ITALIC_FROM ? glyph + 4 : glyph)}> <${hex(letters.charCodeAt(i))}>`);
    }
  }
  const blocks: string[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    blocks.push(`${part.length} beginbfchar\n${part.join('\n')}\nendbfchar`);
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Cambria-Glyphs def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${blocks.join('\n')}\nendcmap\nend\nend`;
}

const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

// Does the file name Cambria anywhere? Newer PDFs keep their font entries
// inside compressed "object streams", which are opened to look.
async function namesCambria(data: Uint8Array): Promise<boolean> {
  const raw = text(data);
  if (raw.includes('Cambria')) return true;
  if (typeof DecompressionStream === 'undefined') return false;
  for (let at = raw.indexOf('/ObjStm'); at >= 0; at = raw.indexOf('/ObjStm', at + 7)) {
    const word = raw.indexOf('stream', at + 7);
    const end = raw.indexOf('endstream', word);
    if (word < 0 || end < 0) break;
    const start = word + (raw[word + 6] === '\r' ? 8 : 7);
    let found = '';
    try {
      const reader = new Blob([data.slice(start, end)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        found += text(value);
      }
    } catch {
      /* the line break before "endstream" ends it early: what was read counts */
    }
    if (found.includes('Cambria')) return true;
  }
  return false;
}

let standIn: Promise<unknown> | null = null;
function loadStandIn(): Promise<unknown> {
  standIn ??= Promise.all(
    ([
      ['Cambria', regular, '400', 'normal'],
      ['Cambria Italic', italic, '400', 'italic'],
      ['Cambria Bold', bold, '700', 'normal'],
      ['Cambria Bold Italic', boldItalic, '700', 'italic'],
    ] as const).map(async ([own, url, weight, style]) => {
      const face = new FontFace('Cambria', `local("${own}"), url("${url}")`, { weight, style });
      document.fonts.add(await face.load());
    })
  ).catch(() => {
    standIn = null; // offline: the page still shows, in the phone's own font
  });
  return standIn;
}

/** The PDF, ready to be shown: as it came, unless it needs Cambria and lacks it. */
export async function withCambria(data: Uint8Array): Promise<Uint8Array> {
  try {
    if (!(await namesCambria(data))) return data;
    const { PDFDocument, PDFDict, PDFName, PDFArray, PDFStream, PDFRawStream, decodePDFRawStream } = await import('pdf-lib');
    const doc = await PDFDocument.load(data, { updateMetadata: false });
    const n = PDFName.of;
    let missing = false;
    let repaired = false;
    for (const [, obj] of doc.context.enumerateIndirectObjects()) {
      if (!(obj instanceof PDFDict)) continue;
      const name = String(obj.get(n('BaseFont')) || '');
      if (!/^\/([A-Z]{6}\+)?Cambria(?!.*Math)/.test(name)) continue;
      const kids = obj.lookup(n('DescendantFonts'));
      const composite = kids instanceof PDFArray;
      const font = composite ? kids.lookup(0) : obj;
      if (!(font instanceof PDFDict)) continue;
      const about = font.lookup(n('FontDescriptor'));
      if (about instanceof PDFDict && ['FontFile', 'FontFile2', 'FontFile3'].some((k) => about.has(n(k)))) continue;
      missing = true;
      if (!composite || !String(obj.get(n('Encoding'))).startsWith('/Identity')) continue;
      if (font.lookup(n('CIDToGIDMap')) instanceof PDFStream) continue; // its own numbering
      const own = obj.lookup(n('ToUnicode'));
      if (own instanceof PDFRawStream && /beginbf(char|range)/.test(text(decodePDFRawStream(own).decode()))) continue;
      obj.set(n('ToUnicode'), doc.context.register(doc.context.flateStream(toUnicodeMap(/italic|oblique/i.test(name)))));
      repaired = true;
    }
    if (missing) await loadStandIn();
    return repaired ? await doc.save({ updateFieldAppearances: false }) : data;
  } catch {
    return data; // locked or damaged: shown as it came
  }
}
