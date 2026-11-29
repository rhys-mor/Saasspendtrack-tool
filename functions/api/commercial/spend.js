import {json} from '../../_shared/util.js';
import {requireCommercialOwner} from '../../_shared/commercial-owner.js';
import {rollup} from '../../_shared/commercial-rollup.js';
export async function onRequestGet({request,env}){
 const g=await requireCommercialOwner(request,env);if(g.response)return g.response;
 try {
 const {results=[]}=await env.DB.prepare('SELECT l.*,c.supplier_id,COALESCE(l.reseller_id,c.reseller_id) AS effective_reseller,p.publisher_id,p.id AS product_id FROM commercial_purchase_lines l JOIN commercial_contracts c ON c.account_id=l.account_id AND c.id=l.contract_id JOIN commercial_skus s ON s.account_id=l.account_id AND s.id=l.sku_id JOIN commercial_products p ON p.account_id=s.account_id AND p.id=s.product_id WHERE l.account_id=? LIMIT 10001').bind(g.membership.account_id).all();
 if(results.length>10000)return json({error:'report_limit'},409);
 return json({basis:'annualized_recurring_catalogue_not_actual_spend',groups:rollup(results.map(l=>({...l,reseller_id:l.effective_reseller})))},200,{'Cache-Control':'private, no-store'});
 } catch (_) { return json({error:'report_unavailable'},503,{'Cache-Control':'no-store'}); }
}
