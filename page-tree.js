'use strict';

// PDF.js can correct an overstated root Count in memory. Validate the original
// tree before choosing page indices, including every intermediate count.
function checkedPageCount(doc, ErrorType = Error) {
  const seen = new Set();
  const {PDFDict, PDFName, PDFPageLeaf, PDFPageTree, PDFRef} = PDFLib;
  const name = PDFName.of;
  // pdf-lib leaves indirect /Type entries as generic dictionaries. Restore
  // the typed view in its in-memory context so getPages sees the same tree.
  function count(ref) {
    let node = doc.context.lookup(ref);
    if (!(node instanceof PDFPageLeaf || node instanceof PDFPageTree) && node instanceof PDFDict && node.get(name('Type')) instanceof PDFRef && ref instanceof PDFRef) {
      const type = node.lookup(name('Type'));
      const Kind = type === name('Page') ? PDFPageLeaf : type === name('Pages') ? PDFPageTree : null;
      if (!Kind) throw Error();
      node = Kind.fromMapWithContext(node.asMap(), doc.context);
      doc.context.assign(ref, node);
    }
    if (seen.has(node)) throw Error();
    seen.add(node);
    if (node instanceof PDFLib.PDFPageLeaf) return 1;
    if (!(node instanceof PDFLib.PDFPageTree)) throw Error();
    const kids = node.Kids();
    let total = 0;
    for (let i = 0; i < kids.size(); i++) total += count(kids.get(i));
    if (node.Count().asNumber() !== total) throw Error();
    return total;
  }
  try {
    return count(doc.catalog.get(name('Pages')));
  } catch {
    throw new ErrorType('The page count is inconsistent. Check the original or request a fresh PDF.');
  }
}
