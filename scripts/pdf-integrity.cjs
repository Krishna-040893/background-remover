// Inlined in the pinned browser worker by vendor-pdf.cjs. No runtime imports.
function validateOutline(bytes, start, end, count) {
  if (start === end) return;
  const fail = () => { throw Error('Incomplete TrueType outline'); };
  const word = at => {
    if (at + 2 > end) fail();
    return bytes[at] * 256 + bytes[at + 1];
  };
  if (end - start < 10) fail();
  const contours = word(start);
  let pos = start + 10;
  if (contours === 65535) {
    let flags, instructions = false;
    do {
      flags = word(pos);
      instructions ||= !!(flags & 256);
      if (word(pos + 2) >= count) fail();
      pos += 4 + (flags & 1 ? 4 : 2);
      pos += flags & 128 ? 8 : flags & 64 ? 4 : flags & 8 ? 2 : 0;
    } while (flags & 32);
    if (instructions) pos += 2 + word(pos);
    if (pos > end) fail();
    return;
  }
  if (contours > 32767) fail();
  if (!contours) return;
  let points = 0;
  for (let c = 0; c < contours; c++, pos += 2) {
    const next = word(pos) + 1;
    if (next <= points) fail();
    points = next;
  }
  pos += 2 + word(pos);
  let coords = 0;
  while (points > 0) {
    if (pos >= end) fail();
    const flags = bytes[pos++];
    if ((flags & 8) && pos >= end) fail();
    const run = flags & 8 ? bytes[pos++] + 1 : 1;
    if (run > points) fail();
    points -= run;
    coords += run * ((flags & 2 ? 1 : flags & 16 ? 0 : 2) +
                     (flags & 4 ? 1 : flags & 32 ? 0 : 2));
  }
  if (pos + coords > end) fail();
}

function harden(replace) {
  // Cache decoder failures as well as bytes. A failed annotation can be
  // re-read by a thumbnail, preview or export after reset() rewinds it.
  replace('get isEmpty(){for(;!this.eof&&0===this.bufferLength;)', `
    readChecked(...args){
      if(this.decodeFailure)throw this.decodeFailure;
      try{return this.readBlock(...args)}
      catch(error){
        this.decodeFailure=error;
        this.bufferLength=this.pos=0;
        this.eof=false;
        throw error;
      }
    }
    get isEmpty(){for(;!this.eof&&0===this.bufferLength;)`);
  for(const call of [
    '0===this.bufferLength;)this.readBlock()',
    'if(this.eof)return-1;this.readBlock()',
    'this.bufferLength<a;)this.readBlock(t)',
    'for(;!this.eof;)this.readBlock(t)',
    'if(void 0===t)for(;!this.eof;)this.readBlock()',
    'this.bufferLength<=n&&!this.eof;)this.readBlock()',
    'clone(){for(;!this.eof;)this.readBlock()'
  ]) replace(call,call.replace('readBlock','readChecked'));
  // The accent conversion uses CFFFont instead of checkAndRepair. For
  // composite fonts follow the same forward mapping, including aliases.
  replace('this.cff=n.parse();this.cff.duplicateFirstGlyph();',
    'this.cff=n.parse();this.originalCount=this.cff.charStrings.count;this.cff.duplicateFirstGlyph();');
  replace('if(t.composite){let t,o;if(n?.length>0){t=Object.create(null);for(let e=0,a=n.length;e<a;e++){const a=n[e];void 0!==a&&(t[a]=e)}}s=Object.create(null);if(e.isCIDFont)for(i=0;i<r.length;i++){const e=r[i];o=a.charCodeOf(e);void 0!==t?.[o]&&(o=t[o]);s[o]=i}else for(i=0;i<e.charStrings.count;i++){o=a.charCodeOf(i);s[o]=i}return s}', `
    if(t.composite){
      const map=Object.create(null);
      const byCid=e.isCIDFont&&!n?.length ? new Map(r.map((cid,gid)=>[cid,gid])) : null;
      a.forEach((code,cid)=>{
        if(typeof cid==="string")cid=convertCidString(code,cid,true);
        const gid=n?.length?n[cid]:byCid?byCid.get(cid):cid;
        if(Number.isInteger(gid)&&gid>=0&&gid<this.originalCount)map[code]=gid;
      });
      return map;
    }`);
  // Identity CMaps can cover 65536 codes even for tiny subsets. Validate
  // only codes requested for drawing, before falling back to a raw code.
  replace('const r=t.getGlyphMapping(n);let i=null',
    'const r=t.getGlyphMapping(n);if(n.composite&&t instanceof CFFFont)this.cffCodes=r;let i=null');
  replace('_charToGlyph(e,t=!1){let n,a,r,s=',
    '_charToGlyph(e,t=!1){if(this.cffCodes&&this.cffCodes[e]===undefined)throw Error("Missing CFF glyph");let n,a,r,s=');
  // Stencils bypass getImageBytes. Each 1-bit row starts on a byte boundary.
  // Check before the single-pixel shortcut, inversion or canvas expansion can
  // turn missing samples into an apparently solid or transparent mask.
  const dimensions = 'u=c.get("W","Width"),m=c.get("H","Height");';
  replace(dimensions, dimensions + `
    if(c.get("IM","ImageMask")&&(!Number.isSafeInteger(u)||u<1||!Number.isSafeInteger(m)||m<1))
      throw new FormatError("Invalid image mask dimensions");`);
  replace('l=(a+7>>3)*r,f=await e.getImageData(l),c=1===a&&1===r&&o===(0===f.length||!!(128&f[0]))', `
    l=Math.ceil(a/8)*r;
    if(!Number.isSafeInteger(l))throw new FormatError("Invalid image mask size");
    e.reset();
    const f=await e.getImageData(l);
    if(f.length<l)throw new FormatError("Incomplete image mask");
    const c=a===1&&r===1&&o===!!(f[0]&128)`);
  // Explicit masks, soft masks and ordinary packed samples use getImageBytes.
  // Specialised image decoders can instead return converted colour channels.
  const samples = 'const i=await this.image.getImageData(e,this.jpxDecoderOptions);';
  replace(samples, samples + `
    if(i.length<e&&(!i.length||this.imageMask||!this.image.isImageStream))
      throw new FormatError("Incomplete decoded image");`);
  // Route accented outlines through the CFF conversion that builds seacMap.
  replace('e.duplicateFirstGlyph();const t=new CFFCompiler(e);',
    'if(e.seacs?.length)return this.convert(this.name,new CFFFont(new Stream(i["CFF "].data),n),n);e.duplicateFirstGlyph();const t=new CFFCompiler(e);');
  replace('if(0===j)return i;let k=p+j;', 'if(0===j&&d===0)return i;let k=p+j;');
  replace('else if(14===f){if(s>=4)', 'else if(14===f){if(s>Number(e.firstStackClearing)&&s<4)return false;if(s>=4)');
  // A composite OpenType wrapper must propagate the same failure as bare CFF.
  replace('catch{warn("Failed to compile font "+n.loadedName)}', 'catch(error){throw error}');
  replace('for(let l=0;l<o;){const f=t[l++];let c=null;if(12===f)',
    'for(let l=0;l<o;){if(s>48)return false;const f=t[l++];let c=null;if(12===f)');
  replace('s-=4;if(this.seacAnalysisEnabled)', 'if(s>4+Number(e.firstStackClearing))return false;s-=4;if(this.seacAnalysisEnabled)');
  replace('t.charStrings=d.charStrings;t.seacs=d.seacs;',
    'for(const pair of d.seacs)if(pair){for(const code of pair.slice(2)){'+
    'const name=ma[code];if(!name||name===".notdef"||!t.charset.charset.includes(name))throw Error("Invalid CFF accents")}}'+
    't.charStrings=d.charStrings;t.seacs=d.seacs;');
  replace('const e=sanitizeGlyph(m,w[g].offset,w[g].endOffset,d,y,r),t=e.length;',
    'validateOutline(m,w[g].offset,w[g].endOffset,n);'+
    'const e=sanitizeGlyph(m,w[g].offset,w[g].endOffset,d,y,r),t=e.length;'+
    'if(!t&&w[g].offset!==w[g].endOffset&&(m[w[g].offset]||m[w[g].offset+1]))throw Error("Lost TrueType outline");');

  // Lookup can throw before getOperatorList returns a promise. Record the
  // failure on this glyph and permit pages which never request it.
  replace('const t=l.get(e),a=new OperatorList;return s.getOperatorList({stream:t,task:n,resources:f,operatorList:a})',
    'const a=new OperatorList;return Promise.resolve().then(()=>s.getOperatorList({stream:(()=>{const stream=l.get(e);if(stream instanceof NullStream)throw Error("Empty filtered glyph");return stream})(),task:n,resources:f,operatorList:a}))');
  replace('warn(`_parsedAnnotations: "${e}".`);return null', 'throw e');
  // A blank page may have no commands. A raster image requires samples,
  // even when the image has no filter and makeFilter is never reached.
  replace('filter(e,t,n){let a=t.get("F","Filter")',
    'filter(e,t,n){if(n===0&&t.get("Subtype")?.name==="Image")throw Error("Empty image stream");let a=t.get("F","Filter")');
  replace('if(0===n){warn(`Empty "${t}" stream.`);return new NullStream}',
    'if(0===n||e instanceof NullStream){if(["Fl","FlateDecode","LZW","LZWDecode"].includes(t)&&e.dict?.get("Subtype")?.name!=="Image")return new NullStream;throw Error("Empty filtered stream")}');
  replace('r!==(65535&~n)&&(0!==n||0!==r)', 'r!==(65535&~n)');
  // One decoder for disk/HTTPS. A rejected native stream must not be
  // retried as a shorter byte array. Check the Adler trailer including
  // any aligned bytes the Huffman reader already buffered.
  replace('class FlateStream extends DecodeStream{#W=!0;', 'class FlateStream extends DecodeStream{#W=!1;');
  replace('const{decompressed:e,compressed:t}=await this.asyncGetBytesFromDecompressionStream("deflate");if(e)return e;this.#W=!1;this.stream=new Stream(t,2,t.length,this.stream.dict);this.reset();return null',
    'this.reset();return this.getBytes()');
  replace('readBlock(){let e,t,n;const a=this.stream;try{t=this.getBits(3)}', `
    readBlock(){
      if(this.invalidBlock)throw this.invalidBlock;
      try{
        this.readCheckedBlock();
        if(!this.eof)return;
        if(this.codeSize&7)this.getBits(this.codeSize&7);
        let expected=0;
        for(let j=0;j<4;j++)expected=expected*256+this.getBits(8);
        let low=1,high=0;
        for(let i=0;i<this.bufferLength;i++){
          low=(low+this.buffer[i])%65521;
          high=(high+low)%65521;
        }
        if(expected!==high*65536+low)throw Error("Invalid Flate checksum");
      }catch(error){
        this.invalidBlock=error;
        this.bufferLength=0;
        this.eof=false;
        throw error;
      }
    }
    readCheckedBlock(){let e,t,n;const a=this.stream;try{t=this.getBits(3)}`);
  replace('const e=this.readBits(c),r=m>0;if(e<256)',
    'const e=this.readBits(c),r=m>0;if(e===null||e>i||(e===i&&!m))throw Error("Incomplete LZW stream");if(e<256)');
  replace('if(!e||e.length<2||128===e[0])', 'if(!e.length||(e.length<2&&e[0]!==128))throw Error("Short run");if(128===e[0])');
  replace('const e=this.stream.getBytes(a);t.set(e,n);n+=a', 'const e=this.stream.getBytes(a);if(e.length<a)throw Error("Short run");t.set(e,n);n+=a');
  replace('if(-1===t||126===t){this.eof=!0;return}const n=this.bufferLength;',
    'if(-1===t||126===t){if(t!==126||e.getByte()!==62)throw Error("Short ASCII85 stream");this.eof=!0;return}const n=this.bufferLength;');
  replace('if(r<5){s.fill(117,r,5);this.eof=!0}', 'if(r<5){if(t!==126||r<2||e.getByte()!==62)throw Error("Short ASCII85 group");s.fill(117,r,5);this.eof=!0}');
  replace('a=this.stream.getBytes(e);this.eof=!a.length;', 'a=this.stream.getBytes(e);if(n!==-1&&a.length!==e)throw Error("Short predictor row");this.eof=!a.length;');
  replace('s=this.stream.getBytes(e);this.eof=!s.length;', 's=this.stream.getBytes(e);if(s.length&&s.length!==e)throw Error("Short predictor row");this.eof=!s.length;');
  replace('const e=this.stream.getBytes(8e3);if(!e.length){this.eof=!0;return}',
    'const e=this.stream.getBytes(8e3);if(!e.length)throw Error("Incomplete ASCIIHex stream");');
  replace('if(62===t){this.eof=!0;break}continue}e=9+(15&t)',
    'if(62===t){this.eof=!0;break}if(![0,9,10,12,13,32].includes(t))throw Error("Invalid ASCIIHex digit");continue}e=9+(15&t)');
  replace('for(r=0;r<5;++r)i=85*i+(s[r]-33);',
    'for(r=0;r<5;++r){if(s[r]<33||s[r]>117)throw Error("Invalid ASCII85 digit");i=85*i+(s[r]-33)}if(i>4294967295)throw Error("ASCII85 overflow");');
  replace('warn("Unterminated hex string");break', 'throw Error("Incomplete hex string")');
  replace('if(-1===a)this._hexStringWarn(t);', 'if(-1===a)throw Error("Invalid hex digit");');
  // Decoded strings can terminate midway through a drawing command.
  replace('case-1:warn("Unterminated string");t=!0;break;case 40:', 'case-1:throw Error("Incomplete literal");case 40:');
  replace('case-1:warn("Unterminated string");t=!0;break;case 110:', 'case-1:throw Error("Incomplete escape");case 110:');
}

module.exports = { harden, validateOutline };
