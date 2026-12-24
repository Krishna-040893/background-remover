'use strict';

// Serialized into the isolated qpdf worker. Never forward raw diagnostics to the page.
async function createPdfReader() {
  let pages, invalid, sizeWarning, unexpected;
  const pdf = await Module({
    wasmBinary:wasmBytes, noInitialRun:true,
    print(line) {
      if (/^\d+$/.test(line)) pages=Number(line);
      // --show-pages walks the tree. --show-npages only reports its declared Count.
      const page=/^page (\d+): \d+ \d+ R$/.exec(line);
      if (page) {
        if (Number(page[1])!==pages+1) throw Error();
        pages++;
      }
    },
    printErr(line) {
      if (/invalid password/.test(line)) invalid=true;
      const match=/^WARNING: \/input\.pdf: reported number of objects \((\d+)\) is not one plus the highest object number \((\d+)\)$/.exec(line);
      if (match && Number(match[1])>Number(match[2])+1) sizeWarning=true;
      else if (!/^[^:]+: operation succeeded with warnings(; resulting file may have some problems)?$/.test(line)) unexpected=true;
    }
  });
  function run(...args) {
    pages=0;
    invalid=sizeWarning=unexpected=false;
    const code=pdf.callMain(['--suppress-password-recovery',...args]);
    // Only an overstated trailer count is recoverable. Reject repairs and other warnings.
    const warning=code===3 && sizeWarning && !unexpected;
    return {ok:code===0 || warning,warning,invalid,pages};
  }
  function verify(file,expected,recovered) {
    const out=run('--show-pages',file);
    if (!expected || !out.ok || out.warning || out.pages!==expected) throw Error();
    if (recovered) {
      const check=run('--check',file);
      if (!check.ok || check.warning) throw Error();
    }
  }
  return {fs:pdf.FS,run,verify};
}
