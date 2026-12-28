'use strict';
(() => {
const $=id=>document.getElementById(id);
const q=(selector)=>document.querySelector(selector);
const qa=(selector)=>[...document.querySelectorAll(selector)];
const seed=window.LUBY_EXPENSE_DATA||{baseMonthTotals:{},augustBase:[],fixed:[]};
const baseMonthTotals=seed.baseMonthTotals||{}, augustBase=seed.augustBase||[], fixed=seed.fixed||[];
const key='luby-expense-preview-v1', ledgerKey='luby-expense-reimbursements-v1';
let preview=false;
const money=n=>'NT$'+Math.round(n).toLocaleString('zh-TW');
const owner='店長（黃彥陸）';
const esc=v=>String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const id=()=>crypto.randomUUID();
const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function read(k,fallback){const raw=localStorage.getItem(k);return raw===null?fallback:JSON.parse(raw)}
function custom(){const rows=read(key,[]);if(!Array.isArray(rows))throw Error('支出資料格式異常，請先備份處理。');return rows}
function ledger(){const value=read(ledgerKey,{reviews:{},batches:[]});if(!value||typeof value.reviews!=='object'||!value.reviews||!Array.isArray(value.batches))throw Error('報銷紀錄格式異常，請先備份處理。');return value}
function write(k,v){localStorage.setItem(k,JSON.stringify(v))}
function rows(){return [...augustBase.map((r,i)=>({...r,ref:'base:'+String(r.id??i),base:true})),...custom().map(r=>({...r,ref:'custom:'+String(r.id)}))]}
const signature=r=>JSON.stringify([String(r.date),String(r.item),Number(r.amount),String(r.payment),r.updatedAt??null]);
const sortRows=(a,b)=>String(b.date).localeCompare(String(a.date))||b.ref.localeCompare(a.ref);
const activeBatch=(r,l)=>l.batches.find(b=>!b.revokedAt&&b.items.some(i=>i.ref===r.ref));
function state(r,l){
  const b=activeBatch(r,l);
  if(b){const item=b.items.find(i=>i.ref===r.ref);return {status:item.signature===signature(r)?'paid':'conflict',payee:b.payee,batch:b}}
  if(r.payment==='公司轉帳')return {status:'company',payee:''};
  const historical=l.reviews[r.ref];
  if(historical?.signature===signature(r)&&historical.payee)return {status:'pending',payee:historical.payee};
  if(r.payment==='個人代墊'&&r.advanceReviewed===true&&String(r.advanceBy||'').trim())return {status:'pending',payee:r.advanceBy};
  return {status:'review',payee:historical?.payee||r.advanceBy||''};
}
const statusLabel={company:'不需報銷',review:'待核對',pending:'待報銷',paid:'已報銷',conflict:'資料需確認'};
const enriched=()=>{const l=ledger();return rows().map(r=>({...r,...state(r,l)}))};
const sum=list=>list.reduce((s,r)=>s+Number(r.amount||0),0);
const snapshot=r=>({ref:r.ref,date:r.date,item:r.item,amount:Number(r.amount),payment:r.payment,signature:signature(r)});
let activePanel='add', sub='pending', selected=new Set(), reviewSelected=new Set(), editing=null, reviewTarget=[], batchTarget=[], undoTarget=null, savedTimer, editY=0, busy=false;
const formHome=q('[data-panel="add"]');
function toast(msg){$('saved').textContent=msg;$('saved').classList.add('show');clearTimeout(savedTimer);savedTimer=setTimeout(()=>$('saved').classList.remove('show'),3500)}
function error(e){alert(e?.message||'操作失敗，請稍後再試。')}
async function mutate(fn){
  if(busy)return false;busy=true;
  try{
    if(navigator.locks?.request)await navigator.locks.request('luby-expense-atomic-v1',fn);
    else await fn();
    return true;
  }catch(e){error(e);return false}finally{busy=false}
}
function setOptions(element,options,initial){const old=element.value;element.replaceChildren(...options.map(([v,t])=>new Option(t,v)));element.value=options.some(([v])=>v===old)?old:initial}
function updatePayee(){const isPersonal=q('[name=payment]:checked')?.value==='個人代墊';$('payeeField').hidden=!isPersonal;$('payee').required=isPersonal}
function resetForm(){formHome.appendChild($('expenseForm'));editing=null;$('expenseForm').reset();$('expenseNoteDetails').open=false;$('date').value=today();$('formTitle').textContent='新增一筆支出';$('saveExpense').textContent='儲存這筆支出';$('cancelEdit').hidden=true;$('payeeHelp').textContent='新增個人代墊會列為待報銷。';updatePayee()}
function go(name,preferredSub){if(editing)resetForm();activePanel=name;$('app').dataset.activePanel=name;$('expenseOverview').hidden=name!=='records';$('app').classList.toggle('reim-view',name==='reimburse');qa('[data-panel]').forEach(x=>x.classList.toggle('active',x.dataset.panel===name));qa('[data-go]').forEach(x=>{x.classList.toggle('active',x.dataset.go===name);if(x.matches('.tab,.navbtn'))x.setAttribute('aria-current',x.dataset.go===name?'page':'false')});if(name==='reimburse'){const r=enriched(),next=preferredSub||(!r.some(x=>x.status==='pending')&&r.some(x=>['review','conflict'].includes(x.status))?'review':'pending');setSub(next,false)}refresh();window.scrollTo({top:0,behavior:'instant'})}
function setSub(name,render=true){sub=name;selected.clear();reviewSelected.clear();qa('[data-reim]').forEach(x=>{x.classList.toggle('active',x.dataset.reim===name);x.setAttribute('aria-pressed',String(x.dataset.reim===name))});for(const n of ['pending','review','history'])$(n+'Panel').hidden=n!==name;if(render)renderReimburse()}
function refresh(){
  const r=enriched(),l=ledger(),date=today(),month=date.slice(0,7),year=date.slice(0,4);
  $('monthLabel').textContent=Number(month.slice(5))+' 月支出';$('yearLabel').textContent=year+' 年累計';
  $('monthTotal').textContent=money(sum(r.filter(x=>String(x.date).startsWith(month))));
  $('personalTotal').textContent=money(sum(r.filter(x=>x.status==='pending')));
  $('paidMonth').textContent=money(l.batches.filter(b=>!b.revokedAt&&String(b.date).startsWith(month)).reduce((n,b)=>n+b.total,0));
  const historical=year==='2026'?Object.values(baseMonthTotals).reduce((a,b)=>a+Number(b||0),0):0;
  $('yearTotal').textContent=money(historical+sum(r.filter(x=>String(x.date).startsWith(year+'-'))));
  const review=r.filter(x=>x.status==='review'||x.status==='conflict');
  $('reviewOverviewAmount').textContent=money(sum(review));$('reviewTotal').textContent=review.length+' 筆';
  const months=[...new Set([month,...r.map(x=>String(x.date).slice(0,7)).filter(v=>/^\d{4}-\d{2}$/.test(v))])].sort().reverse();
  setOptions($('monthFilter'),[...months.map(m=>[m,m.replace('-',' 年 ')+' 月']),['all','全部月份']],month);
  const payees=[...new Set([owner,...r.map(x=>x.payee).filter(Boolean),...l.batches.map(b=>b.payee)])];$('payeeOptions').replaceChildren(...payees.map(p=>new Option(p)));
  if(!editing)renderRows(r);renderReimburse(r,l);
}
function badge(r){return '<span class="pill '+r.status+'">'+statusLabel[r.status]+'</span>'}
function renderRows(r=enriched()){
  const filter=$('monthFilter').value,st=$('statusFilter').value,shown=r.filter(x=>(filter==='all'||String(x.date).startsWith(filter))&&(st==='all'||x.status===st)).sort(sortRows);
  $('recordCount').textContent='共 '+shown.length+' 筆 · '+money(sum(shown));
  $('expenseList').innerHTML=shown.length?shown.map(x=>{
    const locked=x.status==='paid'||x.status==='conflict';
    const actions=locked?'<span class="muted small">已鎖定，請先核對報銷紀錄。</span>':(x.status==='review'?'<button class="secondary edit" data-review="'+esc(x.ref)+'">核對</button>':'')+(!x.base?'<button class="secondary edit" data-edit="'+esc(x.ref)+'">編輯</button><button class="secondary delete" data-delete="'+esc(x.ref)+'">刪除</button>':'');
    return '<article class="expense record-row" data-record="'+esc(x.ref)+'"><details class="record-disclosure"><summary class="record-summary"><span class="record-date">'+esc(x.date)+'</span><span class="record-name"><strong>'+esc(x.item)+'</strong><small>'+esc(x.payment)+(x.payee?' · '+esc(x.payee):'')+'</small></span><span class="record-status">'+badge(x)+'</span><strong class="record-money">'+money(x.amount)+'</strong><span class="history-chevron" aria-hidden="true"></span></summary><div class="record-expanded">'+(x.batch?'<p>匯款日期：'+esc(x.batch.date)+'</p>':'')+(x.note?'<p class="record-note">備註：'+esc(x.note)+'</p>':'<p class="muted">沒有備註</p>')+(actions?'<div class="record-actions">'+actions+'</div>':'')+'</div></details></article>';
  }).join(''):'<div class="empty">沒有符合條件的支出</div>';
}
function pendingRows(r=enriched()){return r.filter(x=>x.status==='pending').sort(sortRows)}
// Render only the details needed to recognize the expense; other fields remain
// in the original expense detail and local storage record.
function reimNote(r){
  if(!r.note||(preview&&r.note==='Preview 示意資料'))return '';
  return '<details class="reim-note"><summary>備註</summary><p>'+esc(r.note)+'</p></details>';
}
function reimLine(r,kind,knownUser=false){
  const checked=kind==='pending'?selected.has(r.ref):reviewSelected.has(r.ref);
  const attr=kind==='pending'?'data-pick':'data-review-pick';
  const selectable=kind==='pending'||(r.status==='review'&&r.payment==='個人代墊');
  const text='<span class="reim-item"><span class="reim-item-name">'+esc(r.item)+'</span><small>'+esc(r.date)+(!knownUser&&r.payee?' · '+esc(r.payee):'')+(r.status==='conflict'?' · 資料需確認':'')+'</small></span><strong class="reim-money">'+money(r.amount)+'</strong>';
  return '<div class="reim-line">'+(selectable?'<label class="reim-pick"><input type="checkbox" '+attr+'="'+esc(r.ref)+'" '+(checked?'checked':'')+'>'+text+'</label>':'<div class="reim-pick readonly">'+text+'</div>')+reimNote(r)+(kind==='review'?(r.status==='review'?'<button type="button" class="text-button single-review" data-review="'+esc(r.ref)+'">核對 ›</button>':'<small class="muted conflict-note">請先確認歷史紀錄</small>'):'')+'</div>';
}
function renderHistoryBatch(b){
  const items=b.items.map(i=>'<li><span><strong>'+esc(i.item)+'</strong><small>'+esc(i.date)+'</small></span><strong class="history-item-amount">'+money(i.amount)+'</strong></li>').join('');
  const revoked=b.revokedAt?'<span class="revoked history-revoked">已撤銷</span>':'';
  // A native disclosure makes the whole summary a keyboard-accessible control.
  // The batch itself, its source items, reference and reversal audit remain unchanged.
  return '<details class="history-card compact-history history-entry"><summary class="history-summary"><span class="history-summary-person"><strong>'+esc(b.payee)+'</strong><small>匯款 '+esc(b.date)+' · '+b.items.length+' 筆支出</small></span><span class="history-summary-value"><strong>'+money(b.total)+'</strong>'+revoked+'</span><span class="history-chevron" aria-hidden="true"></span></summary><div class="history-expanded"><ul class="history-items">'+items+'</ul>'+(b.reference?'<p class="history-reference">匯款備註：'+esc(b.reference)+'</p>':'')+'<details class="history-batch-id"><summary>批次編號</summary><p>'+esc(b.id)+'</p></details>'+(b.revokedAt?'<p class="revoked history-undo-note">撤銷日期：'+esc(b.revokedAt.slice(0,10))+' · 原因：'+esc(b.undoReason)+'</p>':'<button type="button" class="secondary history-undo" data-undo="'+esc(b.id)+'">撤銷標記</button>')+'</div></details>';
}
function renderReimburse(r=enriched(),l=ledger()){
  const pending=pendingRows(r),review=r.filter(x=>['review','conflict'].includes(x.status)),people=[...new Set(pending.map(x=>x.payee))].sort((a,b)=>(a===owner?-1:b===owner?1:a.localeCompare(b,'zh-Hant')));
  const paid=l.batches.filter(b=>!b.revokedAt);
  $('pendingCount').textContent=String(pending.length);$('reviewCount').textContent=String(review.length);$('historyCount').textContent=String(paid.length);
  $('pendingAmount').textContent=money(sum(pending));$('reviewAmount').textContent=money(sum(review));$('historyAmount').textContent=money(paid.reduce((n,b)=>n+Number(b.total||0),0));
  $('pendingBatch').hidden=!pending.length;$('pendingDisclaimer').hidden=!pending.length;$('reviewNotice').hidden=!review.length;$('reviewControls').hidden=!review.some(x=>x.status==='review'&&x.payment==='個人代墊');
  $('previewQuickTools').hidden=!(preview&&!r.length&&!l.batches.length&&!Object.keys(l.reviews).length);
  selected=new Set([...selected].filter(ref=>pending.some(x=>x.ref===ref)));
  $('pendingList').innerHTML=pending.length?people.map(person=>{
    const group=pending.filter(x=>x.payee===person);
    return '<section class="reim-group"><div class="reim-group-head"><strong>'+esc(person)+'</strong><label class="reim-all"><input type="checkbox" data-payee-all="'+esc(person)+'">全選</label></div>'+group.map(x=>reimLine(x,'pending',true)).join('')+'</section>';
  }).join(''):'<div class="empty">目前沒有待報銷款項</div>';
  reviewSelected=new Set([...reviewSelected].filter(ref=>review.some(x=>x.ref===ref&&x.status==='review'&&x.payment==='個人代墊')));
  $('reviewList').innerHTML=review.length?'<div class="reim-group">'+review.sort(sortRows).map(x=>reimLine(x,'review')).join('')+'</div>':'<div class="empty">沒有需要核對的歷史支出</div>';
  const groups=new Map();
  for(const b of [...l.batches].sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.createdAt).localeCompare(String(a.createdAt)))){
    const month=/^\d{4}-\d{2}/.test(String(b.date))?String(b.date).slice(0,7):'未分類日期';
    if(!groups.has(month))groups.set(month,[]);groups.get(month).push(b);
  }
  $('historyList').innerHTML=groups.size?[...groups].map(([month,batches])=>'<section class="history-month"><div class="history-month-heading"><strong>'+esc(month.replace(/^(\d{4})-(\d{2})$/,'$1 年 $2 月'))+'</strong><span>已報銷 '+money(batches.filter(b=>!b.revokedAt).reduce((n,b)=>n+b.total,0))+'</span></div>'+batches.map(renderHistoryBatch).join('')+'</section>').join(''):'<div class="empty">還沒有報銷紀錄</div>';
  updateSelection(pending);updateReviewSelection(review);
}
function updateSelection(visible=pendingRows()){
  const picked=visible.filter(x=>selected.has(x.ref)),people=new Set(picked.map(x=>x.payee));$('selectedCount').textContent='已選取 '+picked.length+' 筆';$('selectedTotal').textContent=money(sum(picked));
  $('openBatch').disabled=!picked.length||people.size!==1;
  qa('[data-payee-all]').forEach(input=>{
    const group=visible.filter(x=>x.payee===input.dataset.payeeAll);const count=group.filter(x=>selected.has(x.ref)).length;
    input.checked=group.length>0&&count===group.length;input.indeterminate=count>0&&count<group.length;
  });
  qa('[data-pick]').forEach(input=>{input.checked=selected.has(input.dataset.pick);input.closest('.reim-line')?.classList.toggle('is-picked',input.checked)});
}
function edit(ref){
  const r=enriched().find(x=>x.ref===ref);if(!r||r.base||['paid','conflict'].includes(r.status))return;
  if(editing){resetForm();renderRows()}
  editY=scrollY;editing=ref;for(const f of ['date','item','amount','note'])$(f).value=r[f]??'';$('expenseNoteDetails').open=Boolean(r.note);
  qa('[name=payment]').forEach(x=>x.checked=x.value===r.payment);$('payee').value=r.payee||owner;$('payeeHelp').textContent=r.status==='review'?'此筆歷史支出仍待核對，編輯不會自動認定未報銷。':'代墊人可修正。';
  updatePayee();$('formTitle').textContent='編輯支出';$('saveExpense').textContent='儲存修改';$('cancelEdit').hidden=false;
  const node=qa('[data-record]').find(x=>x.dataset.record===ref);node.style.display='block';node.replaceChildren($('expenseForm'));window.scrollTo({top:editY,behavior:'instant'});
}
function batch(l,entries,payee,date,reference){
  if(!payee||!validDate(date)||date>today()||entries.some(x=>date<String(x.date)))throw Error('請確認匯款日不早於支出日期，且不得晚於今天。');
  if(!entries.length||new Set(entries.map(x=>x.ref)).size!==entries.length||entries.some(x=>activeBatch(x,l)))throw Error('款項狀態已改變，請重新選擇。');
  const items=entries.map(snapshot),total=sum(items);if(!Number.isSafeInteger(total)||total<=0)throw Error('報銷金額異常。');
  l.batches.push({id:id(),payee,date,reference,createdAt:new Date().toISOString(),total,items});
}
function updateReviewSelection(review=enriched().filter(x=>x.status==='review'||x.status==='conflict')){
 const eligible=review.filter(x=>x.status==='review'&&x.payment==='個人代墊');$('reviewSelectAll').disabled=!eligible.length;$('reviewSelectAll').checked=eligible.length>0&&eligible.every(x=>reviewSelected.has(x.ref));$('reviewSelectAll').indeterminate=reviewSelected.size>0&&reviewSelected.size<eligible.length;$('reviewBatch').disabled=!reviewSelected.size;$('reviewBatch').textContent='批次核對（'+reviewSelected.size+' 筆）';
}
function review(refs){
  const all=enriched(),entries=(Array.isArray(refs)?refs:[refs]).map(ref=>all.find(x=>x.ref===ref));
  if(!entries.length||entries.some(r=>!r||r.status!=='review'))return;
  if(entries.some(r=>r.payment!=='個人代墊')){alert('請先在支出明細中確認付款方式，再進行核對。');return;}
  const known=[...new Set(entries.map(r=>r.payee).filter(Boolean))];if(known.length>1){alert('不同代墊人請分開核對。');return}
  reviewTarget=entries.map(r=>({ref:r.ref,signature:signature(r)}));$('reviewDescription').textContent=entries.length+' 筆 · '+money(sum(entries))+' · '+entries.map(r=>r.item).join('、')+(entries.length>1?'（請確認為同一代墊人；若補登匯款，請確定同一筆匯款包含這些支出。）':'');$('reviewPayee').value=known[0]||owner;$('reviewDecision').value='pending';$('reviewPaidFields').hidden=true;$('reviewPaidDate').required=false;$('reviewPaidDate').value='';$('reviewPaidDate').max=today();$('reviewRef').value='';$('reviewDialog').showModal();
}
qa('[data-go]').forEach(b=>b.onclick=()=>go(b.dataset.go));qa('[data-reim]').forEach(b=>b.onclick=()=>setSub(b.dataset.reim));$('reviewShortcut').onclick=()=>go('reimburse','review');$('pendingShortcut').onclick=()=>go('reimburse','pending');$('previewLoadDemo').onclick=()=>$('loadDemo').click();
qa('[name=payment]').forEach(x=>x.onchange=updatePayee);
$('cancelEdit').onclick=()=>{resetForm();refresh();scrollTo({top:editY,behavior:'instant'})};
$('expenseForm').onsubmit=async e=>{
  e.preventDefault();const f=new FormData(e.currentTarget),date=String(f.get('date')),item=String(f.get('item')).trim(),amount=Number(f.get('amount')),payment=f.get('payment'),note=String(f.get('note')||'').trim(),payee=String(f.get('payee')||'').trim(),target=editing;
  if(!validDate(date)||!item||!Number.isSafeInteger(amount)||amount<1||!['公司轉帳','個人代墊'].includes(payment)||payment==='個人代墊'&&!payee){alert('請確認日期、支出項目、金額與代墊人。');return;}
  const ok=await mutate(()=>{const list=custom(),l=ledger(),values={date,item,amount,payment,note};
    if(target){const i=list.findIndex(x=>'custom:'+String(x.id)===target);if(i<0)throw Error('找不到原支出。');const old={...list[i],ref:target},s=state(old,l);if(['paid','conflict'].includes(s.status))throw Error('已報銷的支出須先撤銷報銷標記，才能修改。');
      // 已核對的待報銷支出若修改，保留待報銷狀態；舊待核對支出仍待核對。
      list[i]={...list[i],...values,advanceBy:payment==='個人代墊'?payee:'',advanceReviewed:payment==='個人代墊'&&s.status!=='review',updatedAt:Date.now()};
    }else list.push({id:id(),createdAt:Date.now(),...values,advanceBy:payment==='個人代墊'?payee:'',advanceReviewed:payment==='個人代墊'});
    write(key,list);
  });if(ok){resetForm();if(target){$('monthFilter').value='all';$('statusFilter').value='all'}refresh();toast((target?'已更新：':'已儲存：')+item+' · '+money(amount));if(target)scrollTo({top:editY,behavior:'instant'})}
};
$('expenseList').onclick=async e=>{const btn=e.target.closest('button');if(!btn)return;
  if(btn.dataset.edit)edit(btn.dataset.edit);
  if(btn.dataset.review)review(btn.dataset.review);
  if(btn.dataset.delete){const ref=btn.dataset.delete;if(!confirm('確定刪除這筆支出？此動作不可復原。'))return;const ok=await mutate(()=>{const l=ledger(),r=rows().find(x=>x.ref===ref);if(!r||r.base||activeBatch(r,l))throw Error('已報銷支出不可刪除，請先撤銷。');write(key,custom().filter(x=>'custom:'+String(x.id)!==ref))});if(ok){resetForm();refresh();toast('已刪除支出')}}
};
for(const n of ['monthFilter','statusFilter'])$(n).onchange=()=>{if(editing)resetForm();renderRows()};
$('pendingList').onchange=e=>{
  const input=e.target,visible=pendingRows();
  const r=visible.find(x=>x.ref===input.dataset.pick);
  const isGroup=input.hasAttribute('data-payee-all');
  if(!r&&!isGroup)return;
  const payee=isGroup?input.dataset.payeeAll:r.payee;
  const targets=isGroup?visible.filter(x=>x.payee===payee):[r];
  if(input.checked&&visible.some(x=>selected.has(x.ref)&&x.payee!==payee)){
    updateSelection(visible);alert('請先取消其他代墊人勾選，再登記此人的匯款。');return;
  }
  for(const row of targets){if(input.checked)selected.add(row.ref);else selected.delete(row.ref)}
  updateSelection(visible);
};
$('reviewList').onchange=e=>{const ref=e.target.dataset.reviewPick;if(!ref)return;if(e.target.checked)reviewSelected.add(ref);else reviewSelected.delete(ref);updateReviewSelection()};
$('reviewSelectAll').onchange=e=>{reviewSelected=new Set(e.target.checked?enriched().filter(r=>r.status==='review'&&r.payment==='個人代墊').map(r=>r.ref):[]);renderReimburse()};
$('reviewBatch').onclick=()=>review([...reviewSelected]);
$('reviewList').onclick=e=>{const ref=e.target.closest('[data-review]')?.dataset.review;if(ref)review(ref)};
$('reviewDecision').onchange=()=>{const paid=$('reviewDecision').value==='paid';$('reviewPaidFields').hidden=!paid;$('reviewPaidDate').required=paid};
$('reviewForm').onsubmit=async e=>{e.preventDefault();const targets=[...reviewTarget],payee=$('reviewPayee').value.trim(),decision=$('reviewDecision').value,date=$('reviewPaidDate').value,reference=$('reviewRef').value.trim();if(!payee){alert('請輸入代墊人。');return;}
 const ok=await mutate(()=>{const l=ledger(),all=rows(),entries=targets.map(t=>{const r=all.find(x=>x.ref===t.ref);if(!r||signature(r)!==t.signature||state(r,l).status!=='review'||r.payment!=='個人代墊')throw Error('資料狀態已變更，請重新核對。');return r});for(const r of entries)l.reviews[r.ref]={payee,signature:signature(r),reviewedAt:new Date().toISOString()};if(decision==='paid')batch(l,entries,payee,date,reference);write(ledgerKey,l)});
 if(ok){$('reviewDialog').close();reviewSelected.clear();refresh();toast(decision==='paid'?'已補登歷史匯款':'已確認為待報銷')}
};
$('openBatch').onclick=()=>{const entries=pendingRows().filter(r=>selected.has(r.ref));if(!entries.length||new Set(entries.map(x=>x.payee)).size!==1)return;batchTarget=entries.map(x=>({ref:x.ref,signature:signature(x),payee:x.payee}));$('batchPerson').textContent=entries[0].payee+' · '+entries.length+' 筆';$('batchTotal').textContent=money(sum(entries));$('batchItems').textContent=entries.map(x=>x.item).join('、');$('paidDate').value=today();$('paidDate').max=today();$('batchRef').value='';$('batchNoteDetails').open=false;$('confirmTransfer').checked=false;$('batchDialog').showModal()};
$('batchForm').onsubmit=async e=>{e.preventDefault();if(!$('confirmTransfer').checked)return;const targets=[...batchTarget],date=$('paidDate').value,reference=$('batchRef').value.trim();
 const ok=await mutate(()=>{const l=ledger(),all=rows(),entries=targets.map(t=>{const r=all.find(x=>x.ref===t.ref);if(!r||signature(r)!==t.signature)throw Error('支出已變更，請關閉並重新選取。');const s=state(r,l);if(s.status!=='pending'||s.payee!==t.payee)throw Error('報銷狀態已變更，請關閉並重新選取。');return {...r,...s}});if(new Set(entries.map(x=>x.payee)).size!==1)throw Error('不同代墊人請分開報銷。');batch(l,entries,entries[0].payee,date,reference);write(ledgerKey,l)});
 if(ok){$('batchDialog').close();selected.clear();refresh();setSub('history');toast('已登記報銷，支出金額未重複計入')}
};
$('historyList').onclick=e=>{const ref=e.target.closest('[data-undo]')?.dataset.undo;if(!ref)return;const b=ledger().batches.find(x=>x.id===ref&&!x.revokedAt);if(!b)return;undoTarget=ref;$('undoDescription').textContent=b.payee+'・'+b.items.length+' 筆・'+money(b.total);$('undoReason').value='';$('undoDialog').showModal()};
$('undoForm').onsubmit=async e=>{e.preventDefault();const reason=$('undoReason').value.trim();if(!reason){alert('請輸入撤銷原因。');return}const ok=await mutate(()=>{const l=ledger(),b=l.batches.find(x=>x.id===undoTarget&&!x.revokedAt);if(!b)throw Error('此筆報銷已被撤銷。');b.revokedAt=new Date().toISOString();b.undoReason=reason;write(ledgerKey,l)});if(ok){$('undoDialog').close();refresh();toast('已撤銷標記，款項恢復原核對狀態')}};
qa('[data-close]').forEach(x=>x.onclick=()=>$(x.dataset.close).close());
// Read-only estimates: unknown cycles are never silently counted as monthly.
const fixedCycle=v=>{const s=String(v??'').trim().replace(/\s/g,'');return ['月','每月','月繳','月付','月費','每月繳','每月支付','每月一次'].includes(s)?12:['年','每年','年繳','年付','年度','年費','每年繳','每年支付','每年一次'].includes(s)?1:0};
const knownFixed=fixed.filter(x=>fixedCycle(x[2])&&String(x[1]??'').trim()!==''&&Number.isFinite(Number(x[1]))&&Number(x[1])>=0);
$('fixedOverview').hidden=!fixed.length;
$('fixedMonthly').textContent=knownFixed.length?money(knownFixed.filter(x=>fixedCycle(x[2])===12).reduce((n,x)=>n+Number(x[1]),0)):'—';
$('fixedAnnual').textContent=knownFixed.length?money(knownFixed.reduce((n,x)=>n+Number(x[1])*fixedCycle(x[2]),0)):'—';
const unknownFixed=fixed.length-knownFixed.length;
$('fixedPeriodNotice').hidden=!fixed.length;
$('fixedPeriodNotice').textContent='年度預估＝已知月繳 × 12 ＋ 已知年繳。'+(unknownFixed?' 另有 '+unknownFixed+' 筆週期或金額未確認，未列入預估。':'');
$('fixedList').innerHTML=fixed.length?fixed.map(x=>'<div class="fixed"><div><strong>'+esc(x[0])+'</strong><small>'+esc(x[2]||'週期未確認')+'</small></div><div class="money">'+money(x[1])+'</div></div>').join(''):'<div class="empty">此瀏覽器沒有固定支出資料</div>';
function download(name,data,type){const url=URL.createObjectURL(new Blob([data],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function csv(name,headers,records){const escaped=v=>{let s=String(v??'');if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};download(name,'\ufeff'+[headers,...records].map(r=>r.map(escaped).join(',')).join('\r\n'),'text/csv;charset=utf-8')}
$('exportCsv').onclick=()=>csv('陸比支出明細-'+today()+'.csv',['日期','項目','金額','付款方式','備註','代墊人','報銷狀態','報銷日期','報銷批次'],enriched().sort((a,b)=>a.date.localeCompare(b.date)).map(x=>[x.date,x.item,x.amount,x.payment,x.note,x.payee,statusLabel[x.status],x.batch?.date,x.batch?.id]));
$('exportFixed').onclick=()=>csv('陸比固定支出-2026.csv',['項目','2026金額','週期','備註'],fixed.map(x=>[x[0],x[1],x[2],'每年依實際調漲更新']));
$('exportHistory').onclick=()=>csv('陸比報銷紀錄-'+today()+'.csv',['批次','代墊人','匯款日期','匯款備註','支出日期','支出項目','金額','狀態','撤銷日期','撤銷原因'],ledger().batches.flatMap(b=>b.items.map(i=>[b.id,b.payee,b.date,b.reference,i.date,i.item,i.amount,b.revokedAt?'已撤銷':'已報銷',b.revokedAt,b.undoReason])));
$('exportBackup').onclick=()=>download('陸比支出完整備份-'+today()+'.json',JSON.stringify({version:1,exportedAt:new Date().toISOString(),custom:custom(),seed:{baseMonthTotals,augustBase,fixed},ledger:ledger()},null,2),'application/json');
// 僅 Preview 可載入/匯入資料，且不覆蓋已有明細。
function assertEmpty(){if(rows().length||ledger().batches.length||Object.keys(ledger().reviews).length)throw Error('此 Preview 已有資料，為避免覆蓋，請使用另一個瀏覽器設定檔或無痕視窗。')}
$('loadDemo').onclick=async()=>{if(!preview)return;if(!confirm('載入虛構測試資料？不會修改正式站。'))return;const ok=await mutate(()=>{assertEmpty();const d=today(),m=d.slice(0,7),create=(item,amount,payment,advanceBy,advanceReviewed,day)=>({id:id(),date:m+'-'+day,item,amount,payment,advanceBy,advanceReviewed,note:'Preview 示意資料'});write(key,[create('門市清潔用品',1250,'個人代墊',owner,true,'01'),create('廣告費',8000,'個人代墊',owner,true,'01'),create('活動耗材',3600,'個人代墊','測試員工',true,'01'),create('歷史代墊－運費',850,'個人代墊','',false,'01'),create('吉他進貨',30000,'公司轉帳','',false,'01')])});if(ok){go('reimburse');setSub('pending');toast('已載入 Preview 示意資料')}};
function parseCsv(text){const data=text.replace(/^\ufeff/,'');let records=[],row=[],field='',quoted=false;for(let i=0;i<data.length;i++){const c=data[i];if(quoted){if(c==='"'){if(data[i+1]==='"'){field+='"';i++}else quoted=false}else field+=c}else if(c==='"'&&field==='')quoted=true;else if(c===','){row.push(field);field=''}else if(c==='\r'||c==='\n'){if(c==='\r'&&data[i+1]==='\n')i++;row.push(field);if(row.some(Boolean))records.push(row);row=[];field=''}else field+=c}if(quoted)throw Error('CSV 引號未關閉。');if(field||row.length){row.push(field);if(row.some(Boolean))records.push(row)}return records}
$('importCsv').onclick=()=>{if(preview)$('csvFile').click()};
$('csvFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!preview||!f)return;
 try{if(f.size>5*1024*1024)throw Error('檔案過大。');const [header,...data]=parseCsv(await f.text());if(!header||header.length!==5||!['日期','項目','金額','付款方式','備註'].every(v=>header.includes(v)))throw Error('請使用正式站原版「支出明細 CSV」（五個欄位），新版含報銷資料的 CSV 不可匯入以免遺失狀態。');
 const list=data.map((row,i)=>{const get=k=>row[header.indexOf(k)],date=get('日期'),item=get('項目'),amount=Number(get('金額')),payment=get('付款方式'),note=get('備註')||'';if(row.length!==header.length||!validDate(date)||!item?.trim()||!Number.isSafeInteger(amount)||amount<1||!['公司轉帳','個人代墊'].includes(payment))throw Error('第 '+(i+2)+' 列資料不符合格式，未匯入任何項目。');return {id:id(),date,item,amount,payment,note,importedAt:Date.now()}});if(!list.length)throw Error('CSV 沒有明細。');if(!confirm('匯入 '+list.length+' 筆舊支出到本 Preview？個人代墊將列為待核對。'))return;
 const ok=await mutate(()=>{assertEmpty();write(key,list)});if(ok){go('records');$('monthFilter').value='all';renderRows();toast('已匯入 '+list.length+' 筆，僅存於 Preview')}
 }catch(err){error(err)}
};
window.addEventListener('storage',e=>{if([key,ledgerKey].includes(e.key)){if(editing){resetForm();toast('另一個分頁更新了資料，請重新編輯。')}refresh()}});
$('logout').onclick=async()=>{await fetch('/api/admin-auth',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})}).catch(()=>{});location.href='/admin/'};
async function auth(){try{const r=await fetch('/api/admin-auth',{cache:'no-store',credentials:'same-origin'});if(!r.ok){location.href='/admin/';return}
 try{const environment=await fetch('/api/expense-environment',{cache:'no-store',credentials:'same-origin'});if(environment.ok)preview=(await environment.json()).preview===true}catch{}
 if(preview){$('storageNotice').textContent='Preview 驗收｜資料與正式站隔離，請勿實際匯款。';$('previewTools').hidden=false}
 resetForm();if(window.matchMedia?.('(min-width:760px)').matches)go('records');else go('add');$('app').hidden=false;
 }catch(e){alert('無法載入公司支出：'+e.message+'。未修改原資料。')}}
auth();
})();
