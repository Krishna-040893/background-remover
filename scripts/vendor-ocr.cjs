// Build from an isolated npm installation to keep recognition offline, even on file: URLs.
const fs = require('node:fs');
const path = require('node:path');
const packages = path.resolve(process.argv[2],'node_modules');
const target = path.join(__dirname,'../assets/pdf');
function pinned(name,version) {
  const dir = path.join(packages,name);
  if (require(path.join(dir,'package.json')).version!==version) throw Error('Review version and licences for '+name);
  return dir;
}
const core = pinned('tesseract.js-core','6.1.2');
const eng = pinned('@tesseract.js-data/eng','1.0.0');
const b64 = file => fs.readFileSync(file).toString('base64');
// The SIMD build reads a dense page several times faster. The page already needs
// DecompressionStream, so nearly every browser that can run it supports SIMD.
const source = fs.readFileSync(path.join(core,'tesseract-core-simd-lstm.js'),'utf8')+
  '\nconst wasmData="'+b64(path.join(core,'tesseract-core-simd-lstm.wasm'))+'";\n'+
  'const englishData="'+b64(path.join(eng,'4.0.0_best_int/eng.traineddata.gz'))+'";\n';
fs.writeFileSync(path.join(target,'ocr-engine.js'),
  '/* Tesseract.js-core and English data. See OCR-LICENSES.txt */\nconst ocrEngine = '+JSON.stringify(source)+';\n');
fs.writeFileSync(path.join(target,'OCR-LICENSES.txt'),
  'See COMPONENT-NOTICES.txt for additional third-party notices.\n\n'+
  'tesseract.js-core 6.1.2 (https://github.com/naptha/tesseract.js-core)\n'+
  'Tesseract OCR and English traineddata (https://github.com/tesseract-ocr)\n'+
  'Data distributed via @tesseract.js-data/eng 1.0.0 (https://github.com/naptha/tessdata).\n'+
  'The upstream core and English model are embedded in a classic script for offline use.\n\n'+
  fs.readFileSync(path.join(core,'LICENSE'),'utf8'));
