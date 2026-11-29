import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function reader(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const start = source.indexOf('let tesseractLoading;');
  const end = source.indexOf('/* ---------------------------------------------------------------- RENDER: Contracts v2 */', start);
  assert.ok(start >= 0 && end > start);
  return source.slice(start, end);
}

const source = reader('../index.html');
assert.equal(source, reader('../extensions.js'), 'The app bundle and source must use the same reader');

const visited = [];
const cleaned = [];
const recognized = [];
let workers = 0;
let destroyed = 0;
let terminated = 0;
let unreadable = false;
const context = {
  document: {
    createElement() {
      return { getContext() { return { canvas: this }; } };
    },
  },
  window: {
    Tesseract: {
      async createWorker() {
        workers++;
        return {
          async recognize(canvas) {
            recognized.push(canvas.page);
            return { data: { text: unreadable ? '' : 'Schedule\nSKU AA-SCAN\nEUR 100' } };
          },
          async terminate() {
            terminated++;
          },
        };
      },
    },
  },
  pdfLibrary: {
    GlobalWorkerOptions: {},
    OPS: { paintImageXObject: 1 },
    getDocument({ isEvalSupported, stopAtErrors }) {
      assert.equal(isEvalSupported, false);
      assert.equal(stopAtErrors, true);
      return {
        async destroy() {
          destroyed++;
        },
        promise: Promise.resolve({
          numPages: 7,
          async getPage(number) {
            visited.push(number);
            return {
              async getTextContent() {
                const str = number === 7 ? 'Schedule' : `Page ${number}`;
                return { items: [{ str }] };
              },
              async getOperatorList() {
                return number === 7
                  ? { fnArray: [1], argsArray: [['img', 500, 200]] }
                  : { fnArray: [], argsArray: [] };
              },
              getViewport() {
                return { width: 600, height: 800 };
              },
              render({ canvasContext }) {
                canvasContext.canvas.page = number;
                return { promise: Promise.resolve() };
              },
              cleanup() {
                cleaned.push(number);
              },
            };
          },
        }),
      };
    },
  },
  file: { name: 'contract.pdf', type: '', async arrayBuffer() { return new ArrayBuffer(10); } },
};
runInNewContext(source.replace(/import\('[^']+'\)/, 'pdfLibrary'), context);
const result = await runInNewContext('readContractUpload(file)', context);
assert.deepEqual(visited, [1, 2, 3, 4, 5, 6, 7]);
assert.deepEqual(cleaned, visited);
assert.deepEqual(recognized, [7]);
assert.equal(result.pageCount, 7);
assert.equal(result.text.match(/Schedule/g).length, 1);
assert.match(result.text, /SKU AA-SCAN\nEUR 100/);
assert.equal(workers, 1);
assert.equal(terminated, 1);
assert.equal(destroyed, 1);

unreadable = true;
await assert.rejects(runInNewContext('readContractUpload(file)', context), /Page 7 of 7: No readable scan text/);
assert.equal(terminated, 2);
assert.equal(destroyed, 2);
console.log('PASS: page-aware contract ingestion reads mixed PDFs through the last page and reports unreadable scans');

// A recognizable source is required independently of extraction confidence.
const admissionCases = [
  ['RevOps Workspace Playbook\nRecord vendor, department, business owner, cost and renewal date.', 'non_contract'],
  ['SaaS Spend Track\nTrack software spend and act before renewal deadlines.\nA workspace for Finance, RevOps, Procurement and IT.', 'unverified'],
  ['Tax Invoice #123\nVendor: Apex\nServices Start Date January 1, 2027\nTotal: $5,000\nPayment terms: Net 30', 'non_contract'],
  ['Master Subscription Agreement\nInitial term is 12 months. Either party may give written notice to terminate.', 'contract'],
  ['Vendor: Apex Analytics\nServices Start Date January 1, 2027\nServices End Date December 31, 2027\nTotal: $24,000\nPayment terms: Net 30.', 'contract'],
  ['Contract Amendment No. 2\nThis amendment supersedes the notice provision in the original agreement.', 'contract'],
  ['Statement of Work', 'unverified'],
  ['SKU\nQuantity: 50\nTotal: $800', 'unverified'],
];
for (const [documentText, expected] of admissionCases) {
  context.documentText = documentText;
  assert.equal(runInNewContext('classifyContractDocument(documentText)', context), expected, documentText);
}
const misleadingFilename = { name: 'Signed Agreement.txt', type: 'text/plain',
  async text() { return 'RevOps Workspace Playbook\nTrack subscription renewals and costs.'; } };
context.documentFile = misleadingFilename;
await assert.rejects(runInNewContext('readAdmittedContractUpload(documentFile)', context), /looks like a non-contract/);
