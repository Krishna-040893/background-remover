// npm install --ignore-scripts @neslinesli93/qpdf-wasm@0.3.1 in an isolated folder.
// node scripts/vendor-unlock.cjs <folder> after the main PDF assets are present.
const fs = require('node:fs');
const path = require('node:path');
const pkg = path.resolve(process.argv[2],'node_modules/@neslinesli93/qpdf-wasm');
const dest = path.join(__dirname,'../assets/pdf');
const read = file => fs.readFileSync(path.join(pkg,file),'utf8');
if (JSON.parse(read('package.json')).version!=='0.3.1') throw Error('Check qpdf build and licences first');
const binary = fs.readFileSync(path.join(pkg,'dist/qpdf.wasm')).toString('base64');
// Classic script with embedded bytes keeps file:// usable under connect-src 'none'.
// The pinned Emscripten glue hardcodes URL loading and console output.
// Bind it to embedded bytes and private callbacks instead. Fail on upstream drift.
const source = read('dist/qpdf.js');
const glue = source.replace('await Fa(a);X=b.instance.exports','await WebAssembly.instantiate(f.wasmBinary,a);X=b.instance.exports')
  .replace('oa=console.log.bind(console),r=console.error.bind(console)','oa=f.print,r=f.printErr');
if (!glue.includes('WebAssembly.instantiate(f.wasmBinary,a)') || !glue.includes('oa=f.print,r=f.printErr'))
  throw Error('Unexpected Emscripten loader');
const worker = glue+'\nconst wasmBytes = Uint8Array.from(atob("'+binary+'"), c => c.charCodeAt(0));\n';
fs.writeFileSync(path.join(dest,'unlock-engine.js'),
  '/* qpdf 12.2.0 via @neslinesli93/qpdf-wasm 0.3.1. See UNLOCK-LICENSES.txt */\nconst unlockEngine = '+JSON.stringify(worker)+';\n');
const apache = fs.readFileSync(path.join(dest,'LICENSES.txt'),'utf8').split('END OF TERMS AND CONDITIONS')[0];
fs.writeFileSync(path.join(dest,'UNLOCK-LICENSES.txt'),
  'See COMPONENT-NOTICES.txt for additional third-party notices.\n\n'+
  '@neslinesli93/qpdf-wasm 0.3.1\n'+read('LICENSE')+
  '\nqpdf 12.2.0\nCopyright (c) 2005-2021 Jay Berkenbilt\nCopyright (c) 2022-2025 Jay Berkenbilt and Manfred Holger\n\n'+
  apache.slice(apache.indexOf('Apache License'))+'END OF TERMS AND CONDITIONS\n');
