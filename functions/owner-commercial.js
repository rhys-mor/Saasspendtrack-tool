import { requireCommercialOwner } from './_shared/commercial-owner.js';

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Owner commercial catalogue | SaaS Spend Track</title>
<style nonce="page-nonce">
:root{font:16px/1.5 system-ui;color:#16352c;background:#f5faf7}body{margin:0}main{max-width:1080px;margin:auto;padding:24px}a{color:#11664d}h1{margin:16px 0 0}h2{font-size:1.1rem;margin:0}p{max-width:75ch}#forms{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px}form,section{padding:16px;border:1px solid #c7ded2;border-radius:10px;background:#fff}form{display:grid;gap:8px;align-content:start}label{display:grid;gap:3px;font-size:.87rem}input,select,button{font:inherit;padding:6px;border:1px solid #92aa9e;border-radius:5px;background:#fff;color:inherit}button{background:#12654f;color:white;cursor:pointer}button:disabled{opacity:.55;cursor:wait}table{width:100%;border-collapse:collapse;text-align:left}th,td{padding:8px;border-bottom:1px solid #dbe7df;vertical-align:top}section{margin-top:14px;overflow-x:auto}
</style></head><body><main><a href="/">Back to SaaS Spend Track</a>
<h1>Commercial catalogue</h1><p>Link the contracting supplier and reseller to publisher products and purchase lines. Record each source currency separately. The catalogue stores reviewed purchase lines. Price ramps and amendment precedence need separate source review.</p>
<p id="status" role="status" aria-live="polite">Loading catalogue…</p>
<div id="forms"></div><section><h2>Purchase lines</h2><table><thead><tr><th>Contract</th><th>Supplier</th><th>Reseller</th><th>Publisher</th><th>Product / SKU</th><th>Quantity</th><th>Unit price (minor units)</th><th>Period</th></tr></thead><tbody></tbody></table></section>
</main><script nonce="page-nonce">
const forms = document.querySelector('#forms');
const status = document.querySelector('#status');
const rows = document.querySelector('tbody');
const method = '/api/commercial/';
const definitions = [
  ['Party', 'parties', [['Name','name'],['Roles','roles','roles']]],
  ['Product', 'products', [['Product name','name'],['Publisher','publisherId','publisher']], {kind:'product'}],
  ['SKU', 'products', [['SKU name','name'],['SKU code','externalCode','optional'],['Product','productId','products'],['Unit','unit',['seat','credit','consumption','fixed']]], {kind:'sku'}],
  ['Contract', 'contracts', [['Reference','reference'],['Supplier','supplierId','supplier'],['Reseller','resellerId','reseller','optional'],['Start date','startDate','date'],['End date','endDate','date'],['Notice date','noticeDate','date','optional']]],
  ['Purchase line', 'lines', [['Contract','contractId','contracts'],['SKU','skuId','skus'],['Line reseller','resellerId','reseller','optional'],['Quantity','quantity'],['Unit price in minor units','unitPriceMinor','number'],['Currency (ISO code)','currency'],['Billing period','billingPeriod',['monthly','annual','one_time','usage','custom']]]]
];
async function request(path, body) {
  const response = await fetch(method + path, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {cache:'no-store'});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'request_failed');
  return result;
}
let data;
const items = key => data['commercial_' + key] ?? [];
const byId = (key,id) => items(key).find(item => item.id === id);
function choices(kind) {
  if (Array.isArray(kind)) return kind.map(x => [x,x.replaceAll('_',' ')]);
  if (['publisher','supplier','reseller'].includes(kind)) {
    return items('party_roles').filter(x => x.role === kind).map(x => [x.party_id,byId('parties',x.party_id)?.name ?? 'Unknown party']);
  }
  return items(kind).map(x => [x.id,x.name || x.reference || 'Unnamed contract']);
}
function render() {
  forms.replaceChildren(); rows.replaceChildren();
  for (const [title,path,fields,fixed={}] of definitions) {
    const form = document.createElement('form');
    const heading = document.createElement('h2'); heading.textContent = title; form.append(heading);
    for (const [caption,name,kind,optionality] of fields) {
      const label = document.createElement('label'); label.textContent = caption;
      let input;
      if (kind === 'roles') {
        input = document.createElement('select'); input.multiple = true;
        for (const role of ['supplier','reseller','publisher']) input.add(new Option(role,role));
      } else if (!kind || ['date','number','optional'].includes(kind)) {
        input = document.createElement('input');
        input.type = ['date','number'].includes(kind) ? kind : 'text';
        if (kind === 'number') { input.min='0'; input.step='1'; }
        if (name === 'currency') { input.pattern='[A-Z]{3}'; input.maxLength=3; }
      } else {
        input = document.createElement('select');
        input.add(new Option(optionality === 'optional' ? 'None' : 'Select…',''));
        for (const [value,text] of choices(kind)) input.add(new Option(text,value));
      }
      input.required = kind !== 'optional' && optionality !== 'optional';
      input.name = name; label.append(input); form.append(label);
    }
    const button = document.createElement('button'); button.textContent = 'Add ' + title.toLowerCase(); form.append(button);
    form.addEventListener('submit', async event => {
      event.preventDefault(); button.disabled=true;
      const fields = new FormData(form);
      const body = {...fixed,...Object.fromEntries(fields)};
      for (const key of Object.keys(body)) if (body[key] === '') delete body[key];
      if (path === 'parties') body.roles = fields.getAll('roles');
      if (path === 'lines') body.unitPriceMinor = Number(body.unitPriceMinor);
      try { await request(path,body); await load(); status.textContent = title + ' added.'; }
      catch(error) { status.textContent='Could not add ' + title.toLowerCase() + ' (' + error.message + ').'; }
      finally { button.disabled=false; }
    });
    forms.append(form);
  }
  for (const line of items('purchase_lines')) {
    const contract = byId('contracts',line.contract_id);
    const sku = byId('skus',line.sku_id);
    const product = byId('products',sku?.product_id);
    const names = [contract?.reference,byId('parties',contract?.supplier_id)?.name,byId('parties',line.reseller_id || contract?.reseller_id)?.name,byId('parties',product?.publisher_id)?.name,[product?.name,sku?.external_code || sku?.name].filter(Boolean).join(' / '),line.quantity_decimal,line.currency+' '+line.unit_price_minor,line.billing_period];
    const row = document.createElement('tr');
    for (const value of names) { const cell=document.createElement('td');cell.textContent=value ?? '';row.append(cell); }
    rows.append(row);
  }
}
async function load() { data=await request('catalogue'); render(); }
load().then(()=>status.textContent='Catalogue ready.').catch(()=>status.textContent='Catalogue unavailable. Check preview setup and sign in as the platform owner.');
</script></body></html>`;

export async function onRequestGet({ request, env }) {
  const gate = await requireCommercialOwner(request, env);
  if (gate.response) return gate.response;
  const nonce = crypto.randomUUID();
  return new Response(page.replaceAll('page-nonce', nonce), { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  } });
}
