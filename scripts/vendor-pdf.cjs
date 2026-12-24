// Rebuild the browser assets from an isolated npm installation. See README.md.
const fs = require('node:fs');
const path = require('node:path');
const packages = path.resolve(process.argv[2], 'node_modules');
const esbuild = require(path.join(packages, 'esbuild'));
const dest = path.join(__dirname, '../assets/pdf');
fs.mkdirSync(dest, {recursive: true});
for (const [source, target] of [['fflate/umd/index.js', 'fflate.js'], ['pdf-lib/dist/pdf-lib.min.js', 'pdf-lib.min.js']]) {
  fs.copyFileSync(path.join(packages, source), path.join(dest, target));
}
const pdfjs = path.join(packages,'pdfjs-dist');
if (require(path.join(pdfjs,'package.json')).version !== '5.7.284') throw Error('Review decoder hooks before upgrading PDF.js');
for (const name of ['pdf', 'pdf.worker']) {
  let input = fs.readFileSync(path.join(pdfjs, 'legacy/build', name + '.min.mjs'), 'utf8');
  function replaceOnce(from,to) {
    if (input.split(from).length !== 2) throw Error('Review PDF.js integration point: '+from);
    input = input.replace(from,to);
  }
  if (name === 'pdf.worker') {
    const integrity = require('./pdf-integrity.cjs');
    integrity.harden(replaceOnce);
    input += '\n' + integrity.validateOutline.toString();
    // The decoder can pad a short fax or JBIG2 bitmap up to the requested
    // size. Validate the original coding before that information disappears.
    input = 'import { validateBilevel } from ' + JSON.stringify(path.join(__dirname, 'pdf-bilevel.mjs')) + ';\n' + input;
    const bilevel = 'static async decode(e,t,n,a,r){if(!this.#M){';
    replaceOnce(bilevel, 'static async decode(e,t,n,a,r){r=validateBilevel(e,t,n,a,r);if(!this.#M){');
    replaceOnce('e instanceof BaseStream&&(a=e.getBytes())}this.buffer=await JBig2CCITTFaxImage.decode(e,this.dict.get("Width"),this.dict.get("Height"),a)',
      'e instanceof BaseStream&&(e.reset(),a=e.getBytes())}this.buffer=await JBig2CCITTFaxImage.decode(e,this.dict.get("W","Width"),this.dict.get("H","Height"),a)');
    // ErrorFont emits an empty glyph list. Reject it after loadFont resolves,
    // including cached fonts and failures during embedded font translation.
    const font = 'f=await this.loadFont(l,n,e,r,i,o);';
    replaceOnce(font, font+'if(!this.options.ignoreErrors&&(f.font instanceof ErrorFont||f.font.failedEmbeddedFont))throw Error("PDF font unavailable");');

    // A truncated Type 1 program can still produce plausible, incorrect
    // outlines. Check that every program is complete before conversion.
    input = 'import { validateType1, missingType1 } from ' + JSON.stringify(path.join(__dirname, 'pdf-type1.mjs')) + ';\n' + input;
    const descriptor = 'd=e.get("FontFile","FontFile2","FontFile3");';
    replaceOnce(descriptor, 'd=e.get("FontFile")??e.get("FontFile2")??e.get("FontFile3");if(d!=null&&!(d instanceof BaseStream))throw Error("Invalid font stream");');

    // Never accept a silent system font substitution after a conversion
    // exception in strict rendering. Standard substitutes skip this check.
    replaceOnce('new Type1Font(e,t,n);',
      '(n.isInternalFont||(validateType1(t.getBytes(),ma),t.reset()),new Type1Font(e,t,n));');
    replaceOnce('let o=a.output;i&&(o=[14]);', 'if(i)throw Error("Invalid Type 1 character");let o=a.output;');
    // Older Adobe fonts use the obsolete command 15. Drop its two operands.
    replaceOnce('case 3089:break;default:warn(\'Unknown type 1', 'case 3089:break;case 15:this.stack=[];break;default:warn(\'Unknown type 1');
    // Glyph numbers 9 to 13 without a text code are not tabs or line breaks.
    // Report them as unreadable so extracted text cannot lose a digit.
    replaceOnce('let l=this.toUnicode.get(e)||e;"number"==typeof l&&(l=String.fromCharCode(l));',
      'let l=this.toUnicode.get(e)||e;"number"==typeof l&&(l=String.fromCharCode(l));'+
      'if(e>8&&e<14&&(this.composite||e===11||e===12)&&l===String.fromCharCode(e))l="\\ufffd";');
    // Some PDF writers label a visible hyphen or minus as a soft hyphen. PDF.js
    // skips every invisible format character, which would drop the sign. Keep
    // those that take up space on the page.
    replaceOnce('if(l.isInvisibleFormatMark)continue;',
      'if(l.isInvisibleFormatMark){if(!(o.width>0))continue;o.unicode="\\xad-".includes(o.unicode)?"-":"\\ufffd";}');
    // Text placed separately can be the next column, even one space away. Report
    // each piece with its own position. PDF to Excel joins words itself.
    replaceOnce('if(n*w.spaceInFlowMin<=e&&e<=n*w.spaceInFlowMax){', 'if(n*w.spaceInFlowMin<=e&&e<=n*w.spaceInFlowMax&&!1){');
    // Mark a piece that follows the last one after a single drawn space. A bare
    // gap may be the next column, but a drawn space joins "-" to its amount.
    replaceOnce('if(!u&&l.isWhitespace){', 'if(!u&&l.isWhitespace){const spaceAt=getCurrentTextTransform();');
    replaceOnce('O.translateTextMatrix(c*O.textHScale,0)}saveLastChar(" ");continue}',
      'O.translateTextMatrix(c*O.textHScale,0)}drawnSpace=!drawnSpace&&w.prevTransform&&samePlace(spaceAt,w.prevTransform)?getCurrentTextTransform():[];saveLastChar(" ");continue}');
    replaceOnce('const d=ensureTextContentItem();l.isZeroWidthDiacritic&&(m=0);',
      'const d=ensureTextContentItem();if(!d.str.length)d.spaced=!!drawnSpace&&samePlace(drawnSpace,getCurrentTextTransform());drawnSpace=null;l.isZeroWidthDiacritic&&(m=0);');
    replaceOnce('function saveLastChar(e){', 'let drawnSpace=null;function samePlace(e,t){return Math.hypot(e[4]-t[4],e[5]-t[5])<.02*Math.hypot(t[0],t[1])}function saveLastChar(e){');
    replaceOnce('fontName:e.fontName,hasEOL:e.hasEOL}}', 'fontName:e.fontName,hasEOL:e.hasEOL,spaced:!!e.spaced}}');
    // Report a character with no drawing when the page asks for it.
    replaceOnce('this.cffCodes=r;let i=null',
      'this.cffCodes=r;if(t instanceof Type1Font&&!n.isInternalFont&&!n.composite)'+
      'this.missingType1=missingType1(n,r,n.baseEncodingName?getEncoding(n.baseEncodingName):n.flags&Aa?n.builtInEncoding:ma);let i=null');
    replaceOnce('_charToGlyph(e,t=!1){', '_charToGlyph(e,t=!1){if(this.missingType1?.(e))throw Error("Missing Type 1 character");');
    const fallback='warn(e);this.fallbackToSystemFont(n);return';
    replaceOnce(fallback,'this.failedEmbeddedFont=true;'+fallback);

    // A failed filter must never look like a successfully decoded blank
    // stream. Propagate errors before a page, form or glyph can use it.
    replaceOnce('warn(`Invalid stream: "${e}"`);return new NullStream', 'throw e');
    replaceOnce('warn(`Filter "${t}" is not supported.`);return e',
      'throw new FormatError("Unsupported PDF stream filter")');
    replaceOnce('#V(e){info(e);this.eof=!0}', '#V(e){throw new FormatError(e)}');
    replaceOnce('e.set(t,s);t.length<n&&(this.eof=!0)',
      'if(t.length<n)throw new FormatError("Short Flate block");e.set(t,s)');
    replaceOnce('const l=(65535&t)+a;if(o+n>=i)',
      'const l=(65535&t)+a;if(!l||l>o)throw new FormatError("Invalid Flate distance");if(o+n>=i)');

    // Reject Type 2 charstring underflow and invalid subroutines before
    // CFFParser can substitute endchar or a blank glyph. Preserve PDF.js
    // handling of seac composites, which use a separate drawing path.
    // Reserved instructions, truncated operands and unterminated
    // programs cannot be recovered by deleting bytes from the outline.
    replaceOnce('const f=t[l++];let c=null;if(12===f)',
      'const f=t[l++];if(f===9||f===0||f===2||f===13||f===15||f===16||f===17)return false;'+
      'if(f===14)e.ended=true;let c=null;if(12===f)');
    replaceOnce('else c=Ma[e]}else if(28===f)', 'else if(!(c=Ma[e]))return false}else if(28===f)');
    replaceOnce('h&&(h=this.parseCharString(c,l,u,n))','h&&(h=this.parseCharString(c,l,u,n)&&c.ended)');
    replaceOnce('if(0===s){t[l-1]=14;return!0}return!1','return!1');
    replaceOnce('h||e.set(f,new Uint8Array([14]))',
      'if(!h&&!c.seac)throw new FormatError("Invalid CFF character program");'+
      'h||e.set(f,new Uint8Array([14]))');
    replaceOnce('new DataView(t.buffer,t.byteOffset,t.bytesLength)',
      'new DataView(t.buffer,t.byteOffset,t.byteLength)');
    replaceOnce('if(c){if(c.stem){e.hints+=s>>1;',
      'if(l>o)return false;if(c){if(c.stem){e.hints+=s>>1;');
    replaceOnce('catch{warn("Failed to compile font "+t.loadedName);this.data=e}',
      'catch(error){throw error}');

    // Validate TrueType loca before padding, sorting or clamping offsets.
    // Equal offsets are legal for characters with no outline.
    replaceOnce('u.set(e.data.subarray(0,h));e.data=u;const m=t.data',
      'if(e.data.length<o*(n+1))throw new FormatError("Short loca table");'+
      'u.set(e.data.subarray(0,h));e.data=u;const m=t.data');
    replaceOnce('e>p&&(e=p);w.push({index:g,offset:e,endOffset:0})',
      'if(e<0||e>p||(g&&e<w[g-1].offset))throw new FormatError("Invalid TrueType glyph offset");'+
      'w.push({index:g,offset:e,endOffset:0})');

    // Type 3 loading evaluates even unused drawings. Keep failed names so
    // only a request for that character fails, even on repeated renders.
    const type3 = 'loadType3Data(e,t,n){';
    replaceOnce(type3, type3+'const strictGlyphs=!e.options.ignoreErrors, glyphFont=this.font;');
    const missingGlyph = 'catch(function(t){warn(`Type3 font resource';
    replaceOnce(missingGlyph, 'catch(function(t){if(strictGlyphs){(glyphFont.failedGlyphs??=new Set()).add(e);return}warn(`Type3 font resource');
    const type3Name='this.isType3Font&&(r=n);';
    replaceOnce(type3Name,type3Name+'if(this.failedGlyphs?.has(r))throw Error("Failed Type 3 glyph");');
    // A visible annotation's appearance is part of the page. In strict mode
    // propagate failures to the same stream as errors in the main drawing.
    // The normal success path resets the appearance stream. Also reset it
    // on failure so a preview retry cannot start at the end and look blank.
    const appearance = 'e.getOperatorList(g,n,a,i).catch(function(e){';
    replaceOnce(appearance, 'e.getOperatorList(g,n,a,i).catch(function(reason){'+
      'if(!g.options.ignoreErrors){e.reset();throw reason}');
    replaceOnce('getOperatorList - ignoring annotation data during "${n.name}" task: "${e}".',
      'getOperatorList - ignoring annotation data during "${n.name}" task: "${reason}".');
    // Inline the two upstream JS decoders. Dynamic module loads fail on disk.
    for (const codec of ['jbig2','openjpeg']) {
      const file = codec + '_nowasm_fallback.js';
      const start = input.indexOf(file);
      const hook = input.slice(start,input.indexOf('}catch',start));
      const loader = /\(await import\([\s\S]*?\)\).default\(\)/;
      if (start < 0 || !loader.test(hook)) throw Error('Missing decoder hook for '+file);
      input = input.replace(hook,hook.replace(loader,'decode_'+codec+'()'));
      input = 'import decode_'+codec+' from "./wasm/'+file+'";\n'+input;
    }
  } else {
    // The canvas fallback treated exactly one remaining row as short and
    // painted only one bit from its final byte. Require the packed stride
    // and draw the full width, including on the last row of a chunk.
    replaceOnce('const s=t>f?n:8*t-7,a=-8&s;',
      'if(t<f)throw Error("Incomplete monochrome image");const s=n,a=-8&s;');
    // A missing CharProc entry never reaches the worker glyph evaluator.
    // Leave word spacing and intentionally empty, defined glyphs alone.
    replaceOnce('else warn(`Type3 character "${m.operatorListId}" is not available.`);',
      'else if(this.contentVisible&&!["space","nbspace","nonbreakingspace","uni0020","uni00A0","figurespace"].includes(m.operatorListId))throw Error("PDF glyph unavailable");');
    // The worker can resolve an image dependency to null even with stopAtErrors.
    // Reject the render instead of silently painting a partial page.
    // Reject a drawing that uses an embedded face refused by the browser.
    // Resolve the shared dependency as usual so retries cannot hang.
    replaceOnce('t.disableFontFace=!0;throw i', 't.nativeLoadFailed=true;t.disableFontFace=!0;throw i');
    replaceOnce('r.fontMatrix=n.fontMatrix||s;', 'if(n.nativeLoadFailed)throw Error("Browser rejected embedded font");r.fontMatrix=n.fontMatrix||s;');
    replaceOnce('this.fontLoader.bind(a).catch(()=>t.sendWithPromise("FontFallback",{id:e}))',
      'this.fontLoader.bind(a).catch(()=>{a.nativeLoadFailed=true})');
    const warning = 'warn("Dependent image isn\'t ready yet")';
    if (input.split(warning).length !== 3) throw Error('Review missing-image handling');
    input = input.replaceAll(warning,'(()=>{throw Error("PDF image could not be decoded")})()');

    // A worker stream error can arrive after displayReady resolves. Upstream marks
    // the truncated list as the last chunk, allowing pending renders to succeed.
    // Keep the failure on that list for both current and subsequent consumers.
    replaceOnce('if(o.operatorList){o.operatorList.lastChunk=!0;for(const t of o.renderTasks)',
      'if(o.operatorList){o.operatorList.streamError=t||Error("Incomplete PDF drawing commands");'+
      'o.opListReadCapability?.reject(o.operatorList.streamError);o.operatorList.lastChunk=!0;for(const t of o.renderTasks)');
    replaceOnce('operatorListChanged(){if(this.graphicsReady){',
      'operatorListChanged(){if(this.graphicsReady){if(this.operatorList.streamError){this.cancel(this.operatorList.streamError);return}');
  }
  // Keep the upstream browser globals. Classic scripts also work when opened from disk.
  const result = esbuild.buildSync({
    stdin: {contents:input, resolveDir:pdfjs}, bundle:true, write:false,
    format: 'iife', minify: true, define: {'import.meta.url': '""'},
    banner: {js:input.slice(input.indexOf('/*'), input.indexOf('*/') + 2) + '\n/* RemovePaper classic build with integrated JS decoders and strict image, drawing, font, glyph and annotation error handling. See LICENSES.txt. */'}
  });
  fs.writeFileSync(path.join(dest, name + '.min.js'), result.outputFiles[0].contents);
}
// Only the QR encoder runs here. Neither the CLI nor the Node image writers are bundled.
esbuild.buildSync({
  entryPoints: [path.join(packages, 'qrcode/lib/core/qrcode.js')],
  outfile: path.join(dest, 'qr.js'), bundle: true, minify: true, platform: 'browser',
  format: 'iife', globalName: 'PaperQR', banner: {js:'/* qrcode and dijkstrajs. See LICENSES.txt. */'}
});
const notices = ['pdfjs-dist','pdf-lib','fflate','pako','tslib','@pdf-lib/standard-fonts','@pdf-lib/upng','qrcode','dijkstrajs'].map(name => {
  const dir = path.join(packages, name);
  const file = fs.readdirSync(dir).find(f => /^license(\.|$)/i.test(f));
  return name + ' ' + require(path.join(dir, 'package.json')).version + '\n\n' + fs.readFileSync(path.join(dir, file), 'utf8').trim();
});
for (const name of ['JBIG2','PDFJS_JBIG2','OPENJPEG','PDFJS_OPENJPEG']) {
  notices.push(name+'\n\n'+fs.readFileSync(path.join(pdfjs,'wasm','LICENSE_'+name),'utf8').trim());
}
fs.writeFileSync(path.join(dest, 'LICENSES.txt'), notices.join('\n\n') + '\n');
