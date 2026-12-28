'use strict';
(() => {
const $=id=>document.getElementById(id);
const q=(selector)=>document.querySelector(selector);
const qa=(selector)=>[...document.querySelectorAll(selector)];
// 帳務資料一律來自雲端；這兩個鍵是舊版只存在本裝置的資料，本程式只讀取、永不寫入或清除。
const legacyKey='luby-expense-preview-v1', legacyLedgerKey='luby-expense-reimbursements-v1';
let cloud=null, revision=-1;
let preview=false;
const money=n=>'NT$'+Math.round(n).toLocaleString('zh-TW');
const owner='店長（黃彥陸）';
const esc=v=>String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const validDate=v=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const sortRows=(a,b)=>String(b.date).localeCompare(String(a.date))||b.ref.localeCompare(a.ref);
const statusLabel={company:'不需報銷',review:'待核對',pending:'待報銷',paid:'已報銷',conflict:'資料需確認'};
const ledger=()=>cloud?.ledger||{reviews:{},batches:[]};
const enriched=()=>(cloud?.rows||[]).map(r=>({...r,batch:r.batchId?ledger().batches.find(b=>b.id===r.batchId):undefined}));
const sum=list=>list.reduce((s,r)=>s+Number(r.amount||0),0);
let activePanel='add', sub='pending', selected=new Set(), reviewSelected=new Set(), editing=null, reviewTarget=[], batchTarget=[], undoTarget=null, savedTimer, editY=0, busy=false, editingSignature=null;
const formHome=q('[data-panel="add"]');
function toast(msg){$('saved').textContent=msg;$('saved').classList.add('show');clearTimeout(savedTimer);savedTimer=setTimeout(()=>$('saved').classList.remove('show'),3500)}
function error(e){alert(e?.message||'操作失敗，請稍後再試。')}
// 送出後若連線中斷，同一筆內容重試會沿用原編號，伺服器不會重複記帳。
const pendingRequests=new Map();
const uuid=()=>crypto.randomUUID?.()||'10000000-1000-4000-8000-100000000000'.replace(/[018]/g,c=>(+c^crypto.getRandomValues(new Uint8Array(1))[0]&15>>+c/4).toString(16));
async function request(url,options){
  let r,data=null;
  try{r=await fetch(url,{cache:'no-store',credentials:'same-origin',...options});data=await r.json()}
  catch{throw Object.assign(Error('連線中斷，無法確認是否完成。請保留此畫面，恢復連線後再按一次；不會重複記帳。'),{code:'network'})}
  if(r.ok&&data?.ok)return data;
  if(r.status===413)throw Object.assign(Error('資料超過單次上傳上限，未匯入。'),{code:'invalid'});
  if(r.status===401)throw Object.assign(Error('登入已逾時，這次尚未儲存。請在另一個分頁登入後，回到此畫面再按一次。'),{code:'login'});
  throw Object.assign(Error(data?.error||'操作失敗，請稍後再試。'),{code:data?.code||'server'});
}
function apply(data){
  if(!data.state||data.revision<revision)return;
  cloud=data.state;revision=data.revision;preview=data.preview===true;
}
async function send(body){
  const fingerprint=JSON.stringify(body),requestId=pendingRequests.get(fingerprint)||uuid();
  pendingRequests.set(fingerprint,requestId);
  try{
    const data=await request('/api/expenses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,requestId})});
    pendingRequests.delete(fingerprint);apply(data);return data;
  }catch(e){
    // 明確被拒絕才換新編號；結果不明時保留原編號
    if(!['network','server','unavailable','database'].includes(e.code))pendingRequests.delete(fingerprint);
    throw e;
  }
}
async function mutate(body){
  if(busy)return false;busy=true;$('app').setAttribute('aria-busy','true');
  // 立即回饋：按鈕顯示處理中；沒有送出按鈕的操作（如刪除）改用通知
  const button=q('dialog[open] [type=submit]')||(body.action==='saveExpense'?$('saveExpense'):null),label=button?.textContent;
  if(button)button.textContent='處理中…';else toast('處理中…');
  try{return await send(body)}
  catch(e){$('saved').classList.remove('show');if(button)button.textContent=label;error(e);if(['conflict','busy'].includes(e.code))await sync(true);return false}
  finally{busy=false;$('app').removeAttribute('aria-busy');if(button)button.textContent=label}
}
let syncing=false;
async function sync(force=false){
  if(syncing||(busy&&!force)||!cloud)return;syncing=true;
  try{
    const data=await request('/api/expenses?since='+revision);
    if(!data.unchanged&&data.revision>revision){
      apply(data);refresh();
      const current=editing&&enriched().find(x=>x.ref===editing);
      if(editing&&(!current||current.signature!==editingSignature))toast('另一台裝置更新了這筆支出，請取消編輯後查看最新內容。');
    }
    syncStatus(true);
  }catch(e){syncStatus(false,e)}finally{syncing=false}
}
function syncStatus(ok,e){
  $('storageNotice').classList.toggle('sync-failed',!ok);
  $('storageNotice').textContent=(preview?'Preview 驗收｜測試帳本，與正式帳務分開，請勿實際匯款。 ':'')+(ok
    ?'雲端同步 · '+new Date().toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Taipei'})
    :(e?.code==='login'?'登入已逾時，畫面可能不是最新資料。':'目前無法同步，畫面可能不是最新資料。'));
}
function setOptions(element,options,initial){const old=element.value;element.replaceChildren(...options.map(([v,t])=>new Option(t,v)));element.value=options.some(([v])=>v===old)?old:initial}
function updatePayee(){const isPersonal=q('[name=payment]:checked')?.value==='個人代墊';$('payeeField').hidden=!isPersonal;$('payee').required=isPersonal}
function resetForm(){formHome.appendChild($('expenseForm'));editing=null;editingSignature=null;$('expenseForm').reset();$('expenseNoteDetails').open=false;$('date').value=today();$('formTitle').textContent='新增一筆支出';$('saveExpense').textContent='儲存這筆支出';$('cancelEdit').hidden=true;$('payeeHelp').textContent='新增個人代墊會列為待報銷。';updatePayee()}
function go(name,preferredSub){if(editing)resetForm();activePanel=name;$('app').dataset.activePanel=name;$('expenseOverview').hidden=name!=='records';$('app').classList.toggle('reim-view',name==='reimburse');qa('[data-panel]').forEach(x=>x.classList.toggle('active',x.dataset.panel===name));qa('[data-go]').forEach(x=>{x.classList.toggle('active',x.dataset.go===name);if(x.matches('.tab,.navbtn'))x.setAttribute('aria-current',x.dataset.go===name?'page':'false')});if(name==='reimburse'){const r=enriched(),next=preferredSub||(!r.some(x=>x.status==='pending')&&r.some(x=>['review','conflict'].includes(x.status))?'review':'pending');setSub(next,false)}refresh();window.scrollTo({top:0,behavior:'instant'})}
function setSub(name,render=true){sub=name;selected.clear();reviewSelected.clear();qa('[data-reim]').forEach(x=>{x.classList.toggle('active',x.dataset.reim===name);x.setAttribute('aria-pressed',String(x.dataset.reim===name))});for(const n of ['pending','review','history'])$(n+'Panel').hidden=n!==name;if(render)renderReimburse()}
function refresh(){
  const r=enriched(),l=ledger(),date=today(),month=date.slice(0,7),year=date.slice(0,4);
  $('monthLabel').textContent=Number(month.slice(5))+' 月支出';$('yearLabel').textContent=year+' 年累計';
  $('monthTotal').textContent=money(sum(r.filter(x=>String(x.date).startsWith(month))));
  $('personalTotal').textContent=money(sum(r.filter(x=>x.status==='pending')));
  $('paidMonth').textContent=money(l.batches.filter(b=>!b.revokedAt&&String(b.date).startsWith(month)).reduce((n,b)=>n+b.total,0));
  const historical=year==='2026'?Object.values(cloud?.seed.baseMonthTotals||{}).reduce((a,b)=>a+Number(b||0),0):0;
  $('yearTotal').textContent=money(historical+sum(r.filter(x=>String(x.date).startsWith(year+'-'))));
  const review=r.filter(x=>x.status==='review'||x.status==='conflict');
  $('reviewOverviewAmount').textContent=money(sum(review));$('reviewTotal').textContent=review.length+' 筆';
  const months=[...new Set([month,...r.map(x=>String(x.date).slice(0,7)).filter(v=>/^\d{4}-\d{2}$/.test(v))])].sort().reverse();
  setOptions($('monthFilter'),[...months.map(m=>[m,m.replace('-',' 年 ')+' 月']),['all','全部月份']],month);
  const payees=[...new Set([owner,...r.map(x=>x.payee).filter(Boolean),...l.batches.map(b=>b.payee)])];$('payeeOptions').replaceChildren(...payees.map(p=>new Option(p)));
  // 編輯中不重繪清單以免打斷輸入，但合計要跟上方卡片一致
  if(editing)renderCount(r);else renderRows(r);renderReimburse(r,l);renderFixed();renderLegacy();
}
function badge(r){return '<span class="pill '+r.status+'">'+statusLabel[r.status]+'</span>'}
function renderCount(r){
  const filter=$('monthFilter').value,st=$('statusFilter').value,shown=r.filter(x=>(filter==='all'||String(x.date).startsWith(filter))&&(st==='all'||x.status===st)).sort(sortRows);
  $('recordCount').textContent='共 '+shown.length+' 筆 · '+money(sum(shown));
  return shown;
}
function renderRows(r=enriched()){
  const shown=renderCount(r);
  $('expenseList').innerHTML=shown.length?shown.map(x=>{
    const locked=x.status==='paid'||x.status==='conflict';
    const actions=locked?'<span class="muted small">已鎖定，請先核對報銷紀錄。</span>':(x.status==='review'?'<button class="secondary edit" data-review="'+esc(x.ref)+'">核對</button>':'')+(!x.base?'<button class="secondary edit" data-edit="'+esc(x.ref)+'">編輯</button><button class="secondary delete" data-delete="'+esc(x.ref)+'">刪除</button>':'');
    return '<article class="expense record-row" data-record="'+esc(x.ref)+'"><details class="record-disclosure"><summary class="record-summary"><span class="record-date">'+esc(x.date)+'</span><span class="record-name"><strong>'+esc(x.item)+'</strong><small>'+esc(x.payment)+(x.payee?' · '+esc(x.payee):'')+'</small></span><span class="record-status">'+badge(x)+'</span><strong class="record-money">'+money(x.amount)+'</strong><span class="history-chevron" aria-hidden="true"></span></summary><div class="record-expanded">'+(x.batch?'<p>匯款日期：'+esc(x.batch.date)+'</p>':'')+(x.note?'<p class="record-note">備註：'+esc(x.note)+'</p>':'<p class="muted">沒有備註</p>')+(actions?'<div class="record-actions">'+actions+'</div>':'')+'</div></details></article>';
  }).join(''):'<div class="empty">沒有符合條件的支出</div>';
}
function pendingRows(r=enriched()){return r.filter(x=>x.status==='pending').sort(sortRows)}
// Render only the details needed to recognize the expense; other fields remain
// in the original expense detail.
function reimNote(r){
  if(!r.note||(preview&&r.note==='Preview 示意資料'))return '';
  return '<details class="reim-note"><summary>備註</summary><p>'+esc(r.note)+'</p></details>';
}
function reimLine(r,kind,knownUser=false){
  const checked=kind==='pending'?selected.has(r.ref):reviewSelected.has(r.ref);
  const attr=kind==='pending'?'data-pick':'data-review-pick';
  const selectable=kind==='pending'||(r.status==='review'&&r.payment==='個人代墊');
  const text='<span class="reim-item"><span class="reim-item-name">'+esc(r.item)+'</span><small>'+esc(r.date)+(!knownUser&&r.payee?' · '+esc(r.payee):'')+(r.status==='conflict'?' · 資料需確認':'')+'</small></span><strong class="reim-money">'+money(r.amount)+'</strong>';
  return '<div class="reim-line">'+(selectable?'<label class="reim-pick"><input type="checkbox" '+attr+'="'+esc(r.ref)+'" '+(checked?'checked':'')+'>'+text+'</label>':'<div class="reim-pick readonly">'+text+'</div>')+reimNote(r)+(r.status==='conflict'?'<small class="muted conflict-note">請先確認歷史紀錄</small>':'')+'</div>';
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
  // 新代墊直接列為待報銷；歷史款項核對完後就不再顯示「待核對」
  if(!review.length&&sub==='review')setSub('pending',false);
  $('app').classList.toggle('no-review',!review.length);
  $('pendingCount').textContent=String(pending.length);$('reviewCount').textContent=String(review.length);$('historyCount').textContent=String(paid.length);
  $('pendingAmount').textContent=money(sum(pending));$('reviewAmount').textContent=money(sum(review));$('historyAmount').textContent=money(paid.reduce((n,b)=>n+Number(b.total||0),0));
  $('pendingBatch').hidden=!pending.length;$('pendingDisclaimer').hidden=!pending.length;$('reviewNotice').hidden=!review.length;$('reviewControls').hidden=$('reviewBar').hidden=!review.some(x=>x.status==='review'&&x.payment==='個人代墊');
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
  editY=scrollY;editing=ref;editingSignature=r.signature;for(const f of ['date','item','amount','note'])$(f).value=r[f]??'';$('expenseNoteDetails').open=Boolean(r.note);
  qa('[name=payment]').forEach(x=>x.checked=x.value===r.payment);$('payee').value=r.payee||owner;$('payeeHelp').textContent=r.status==='review'?'此筆歷史支出仍待核對，編輯不會自動認定未報銷。':'代墊人可修正。';
  updatePayee();$('formTitle').textContent='編輯支出';$('saveExpense').textContent='儲存修改';$('cancelEdit').hidden=false;
  const node=qa('[data-record]').find(x=>x.dataset.record===ref);node.style.display='block';node.replaceChildren($('expenseForm'));window.scrollTo({top:editY,behavior:'instant'});
}
function updateReviewSelection(review=enriched().filter(x=>x.status==='review'||x.status==='conflict')){
 const eligible=review.filter(x=>x.status==='review'&&x.payment==='個人代墊');$('reviewSelectAll').disabled=!eligible.length;$('reviewSelectAll').checked=eligible.length>0&&eligible.every(x=>reviewSelected.has(x.ref));$('reviewSelectAll').indeterminate=reviewSelected.size>0&&reviewSelected.size<eligible.length;$('reviewBatch').disabled=!reviewSelected.size;
 const picked=eligible.filter(x=>reviewSelected.has(x.ref));$('reviewSelectedCount').textContent='已選取 '+picked.length+' 筆';$('reviewSelectedTotal').textContent=money(sum(picked));
 qa('[data-review-pick]').forEach(input=>input.closest('.reim-line')?.classList.toggle('is-picked',input.checked));
}
function review(refs){
  const all=enriched(),entries=(Array.isArray(refs)?refs:[refs]).map(ref=>all.find(x=>x.ref===ref));
  if(!entries.length||entries.some(r=>!r||r.status!=='review'))return;
  if(entries.some(r=>r.payment!=='個人代墊')){alert('請先在支出明細中確認付款方式，再進行核對。');return;}
  const known=[...new Set(entries.map(r=>r.payee).filter(Boolean))];if(known.length>1){alert('不同代墊人請分開核對。');return}
  reviewTarget=entries.map(r=>({ref:r.ref,signature:r.signature}));$('reviewDescription').textContent=entries.length+' 筆 · '+money(sum(entries))+' · '+entries.map(r=>r.item).join('、')+(entries.length>1?'（請確認為同一代墊人；若補登匯款，請確定同一筆匯款包含這些支出。）':'');$('reviewPayee').value=known[0]||owner;$('reviewDecision').value='pending';$('reviewPaidFields').hidden=true;$('reviewPaidDate').required=false;$('reviewPaidDate').value='';$('reviewPaidDate').max=today();$('reviewRef').value='';$('reviewDialog').showModal();
}
qa('[data-go]').forEach(b=>b.onclick=()=>go(b.dataset.go));qa('[data-reim]').forEach(b=>b.onclick=()=>setSub(b.dataset.reim));$('reviewShortcut').onclick=()=>go('reimburse','review');$('pendingShortcut').onclick=()=>go('reimburse','pending');$('previewLoadDemo').onclick=()=>$('loadDemo').click();
qa('[name=payment]').forEach(x=>x.onchange=updatePayee);
$('cancelEdit').onclick=()=>{resetForm();refresh();scrollTo({top:editY,behavior:'instant'})};
$('expenseForm').onsubmit=async e=>{
  e.preventDefault();const f=new FormData(e.currentTarget),date=String(f.get('date')),item=String(f.get('item')).trim(),amount=Number(f.get('amount')),payment=f.get('payment'),note=String(f.get('note')||'').trim(),payee=String(f.get('payee')||'').trim(),target=editing;
  if(!validDate(date)||!item||!Number.isSafeInteger(amount)||amount<1||!['公司轉帳','個人代墊'].includes(payment)||payment==='個人代墊'&&!payee){alert('請確認日期、支出項目、金額與代墊人。');return;}
  const values={date,item,amount,payment,note,payee};
  const ok=await mutate({action:'saveExpense',...(target?{ref:target,signature:editingSignature}:{}),values});if(ok){resetForm();if(target){$('monthFilter').value='all';$('statusFilter').value='all'}refresh();toast((target?'已更新：':'已儲存：')+item+' · '+money(amount));if(target)scrollTo({top:editY,behavior:'instant'})}
};
$('expenseList').onclick=async e=>{const btn=e.target.closest('button');if(!btn)return;
  if(btn.dataset.edit)edit(btn.dataset.edit);
  if(btn.dataset.review)review(btn.dataset.review);
  if(btn.dataset.delete){const ref=btn.dataset.delete;if(!confirm('確定刪除這筆支出？其他裝置也會同步刪除。'))return;const r=enriched().find(x=>x.ref===ref);if(!r)return;const ok=await mutate({action:'deleteExpense',ref,signature:r.signature});if(ok){resetForm();refresh();toast('已刪除支出')}}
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
$('reviewDecision').onchange=()=>{const paid=$('reviewDecision').value==='paid';$('reviewPaidFields').hidden=!paid;$('reviewPaidDate').required=paid};
$('reviewForm').onsubmit=async e=>{e.preventDefault();const targets=[...reviewTarget],payee=$('reviewPayee').value.trim(),decision=$('reviewDecision').value,date=$('reviewPaidDate').value,reference=$('reviewRef').value.trim();if(!payee){alert('請輸入代墊人。');return;}
 const ok=await mutate({action:'review',targets,payee,decision,...(decision==='paid'?{date,reference}:{})});
 if(ok){$('reviewDialog').close();reviewSelected.clear();refresh();toast(decision==='paid'?'已補登歷史匯款':'已確認為待報銷')}
};
$('openBatch').onclick=()=>{const entries=pendingRows().filter(r=>selected.has(r.ref));if(!entries.length||new Set(entries.map(x=>x.payee)).size!==1)return;batchTarget=entries.map(x=>({ref:x.ref,signature:x.signature,payee:x.payee}));$('batchPerson').textContent=entries[0].payee+' · '+entries.length+' 筆';$('batchTotal').textContent=money(sum(entries));$('batchItems').textContent=entries.map(x=>x.item).join('、');$('paidDate').value=today();$('paidDate').max=today();$('batchRef').value='';$('batchNoteDetails').open=false;$('confirmTransfer').checked=false;$('batchDialog').showModal()};
$('batchForm').onsubmit=async e=>{e.preventDefault();if(!$('confirmTransfer').checked)return;const targets=[...batchTarget],date=$('paidDate').value,reference=$('batchRef').value.trim();
 const ok=await mutate({action:'reimburse',targets,date,reference});
 if(ok){$('batchDialog').close();selected.clear();refresh();setSub('history');toast('已登記報銷，支出金額未重複計入')}
};
$('historyList').onclick=e=>{const ref=e.target.closest('[data-undo]')?.dataset.undo;if(!ref)return;const b=ledger().batches.find(x=>x.id===ref&&!x.revokedAt);if(!b)return;undoTarget=ref;$('undoDescription').textContent=b.payee+'・'+b.items.length+' 筆・'+money(b.total);$('undoReason').value='';$('undoDialog').showModal()};
$('undoForm').onsubmit=async e=>{e.preventDefault();const reason=$('undoReason').value.trim();if(!reason){alert('請輸入撤銷原因。');return}const ok=await mutate({action:'undo',batchId:undoTarget,reason});if(ok){$('undoDialog').close();refresh();toast('已撤銷標記，款項恢復原核對狀態')}};
qa('[data-close]').forEach(x=>x.onclick=()=>$(x.dataset.close).close());
// Read-only estimates: unknown cycles are never silently counted as monthly.
const fixedCycle=v=>{const s=String(v??'').trim().replace(/\s/g,'');return ['月','每月','月繳','月付','月費','每月繳','每月支付','每月一次'].includes(s)?12:['年','每年','年繳','年付','年度','年費','每年繳','每年支付','每年一次'].includes(s)?1:0};
function renderFixed(){
const fixed=cloud?.seed.fixed||[];
const knownFixed=fixed.filter(x=>fixedCycle(x[2])&&String(x[1]??'').trim()!==''&&Number.isFinite(Number(x[1]))&&Number(x[1])>=0);
$('fixedOverview').hidden=!fixed.length;
$('fixedMonthly').textContent=knownFixed.length?money(knownFixed.filter(x=>fixedCycle(x[2])===12).reduce((n,x)=>n+Number(x[1]),0)):'—';
$('fixedAnnual').textContent=knownFixed.length?money(knownFixed.reduce((n,x)=>n+Number(x[1])*fixedCycle(x[2]),0)):'—';
const unknownFixed=fixed.length-knownFixed.length;
$('fixedPeriodNotice').hidden=!fixed.length;
$('fixedPeriodNotice').textContent='年度預估＝已知月繳 × 12 ＋ 已知年繳。'+(unknownFixed?' 另有 '+unknownFixed+' 筆週期或金額未確認，未列入預估。':'');
$('fixedList').innerHTML=fixed.length?fixed.map(x=>'<div class="fixed"><div><strong>'+esc(x[0])+'</strong><small>'+esc(x[2]||'週期未確認')+'</small></div><div class="money">'+money(x[1])+'</div></div>').join(''):'<div class="empty">目前沒有固定支出資料</div>';
}
function download(name,data,type){const url=URL.createObjectURL(new Blob([data],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
function csv(name,headers,records){const escaped=v=>{let s=String(v??'');if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'};download(name,'\ufeff'+[headers,...records].map(r=>r.map(escaped).join(',')).join('\r\n'),'text/csv;charset=utf-8')}
$('exportCsv').onclick=()=>csv('陸比支出明細-'+today()+'.csv',['日期','項目','金額','付款方式','備註','代墊人','報銷狀態','報銷日期','報銷批次'],enriched().sort((a,b)=>a.date.localeCompare(b.date)).map(x=>[x.date,x.item,x.amount,x.payment,x.note,x.payee,statusLabel[x.status],x.batch?.date,x.batch?.id]));
$('exportFixed').onclick=()=>csv('陸比固定支出-2026.csv',['項目','2026金額','週期','備註'],(cloud?.seed.fixed||[]).map(x=>[x[0],x[1],x[2],'每年依實際調漲更新']));
$('exportHistory').onclick=()=>csv('陸比報銷紀錄-'+today()+'.csv',['批次','代墊人','匯款日期','匯款備註','支出日期','支出項目','金額','狀態','撤銷日期','撤銷原因'],ledger().batches.flatMap(b=>b.items.map(i=>[b.id,b.payee,b.date,b.reference,i.date,i.item,i.amount,b.revokedAt?'已撤銷':'已報銷',b.revokedAt,b.undoReason])));
$('exportBackup').onclick=()=>{if(!cloud)return;download('陸比支出完整備份-'+today()+'.json',JSON.stringify({version:2,source:preview?'cloud-preview':'cloud',exportedAt:new Date().toISOString(),revision,custom:cloud.custom,seed:cloud.seed,ledger:cloud.ledger,deleted:cloud.deleted},null,2),'application/json')};

/* ---------- 舊資料搬移：只讀取本裝置資料，先備份、再核對、最後才匯入 ---------- */
let importSource=null;
function readLegacy(){
  const raw={custom:localStorage.getItem(legacyKey),ledger:localStorage.getItem(legacyLedgerKey)};
  const seed=window.LUBY_EXPENSE_DATA||null;
  if(raw.custom===null&&raw.ledger===null&&!seed)return null;
  const source={kind:'device',custom:raw.custom===null?[]:JSON.parse(raw.custom),ledger:raw.ledger===null?{reviews:{},batches:[]}:JSON.parse(raw.ledger),seed};
  if(!Array.isArray(source.custom))throw Error('支出資料格式異常');
  return {raw,source};
}
function legacyState(){
  let legacy;try{legacy=readLegacy()}catch{return {broken:true}}
  if(!legacy)return null;
  const known=new Set(cloud?.knownRefs||[]),l=legacy.source.ledger;
  const rest=legacy.source.custom.filter(r=>!known.has('custom:'+String(r?.id))).length;
  const missing=rest||(l.batches||[]).some(b=>!cloud?.ledger.batches.some(x=>x.id===b.id))||Object.keys(l.reviews||{}).some(ref=>!cloud?.ledger.reviews[ref])||(legacy.source.seed?.fixed?.length&&!cloud?.seed.fixed.length);
  return {...legacy,rest,missing:Boolean(missing)};
}
function renderLegacy(){
  const s=legacyState();
  $('legacyBanner').hidden=!s||(!s.broken&&!s.missing);
  $('legacyBannerText').textContent=s?.broken?'此裝置的舊資料無法讀取，請先備份並聯絡維護人員。':'此裝置有尚未搬到雲端的舊支出資料'+(s?.rest?'（'+s.rest+' 筆）':'')+'。';
  $('legacyBackup').disabled=!s;$('legacyImport').disabled=!s||s.broken||!cloud;
  $('legacyStatus').textContent=!s?'此瀏覽器沒有舊資料。':s.broken?'舊資料格式異常，仍可下載原始備份。':'此瀏覽器有 '+s.source.custom.length+' 筆舊支出、'+(s.source.ledger.batches?.length||0)+' 個報銷批次；'+(s.missing?'尚未全部搬到雲端。':'已全部搬到雲端，原資料仍保留在此裝置。');
}
function backupLegacy(){
  const stored={};
  for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('luby-expense'))stored[k]=localStorage.getItem(k)}
  let parsed={};try{const legacy=readLegacy();if(legacy)parsed={custom:legacy.source.custom,ledger:legacy.source.ledger}}catch{}
  // localStorage 欄位逐字保留原始內容，即使格式異常也不遺失
  download('陸比支出-此裝置原始備份-'+today()+'.json',JSON.stringify({version:1,exportedAt:new Date().toISOString(),origin:location.origin,...parsed,seed:window.LUBY_EXPENSE_DATA||null,localStorage:stored},null,2),'application/json');
}
function renderImportReport(report,verification){
  const e=report.entries,line=(a,b)=>'<li><span>'+a+'</span><strong>'+b+'</strong></li>';
  $('importReport').innerHTML='<ul class="import-lines">'+line('來源支出',e.source+' 筆 · '+money(e.total))
    +Object.entries(e.months).sort().map(([m,v])=>line('　'+esc(m),money(v))).join('')
    +line(verification?'本次新增':'將新增',e.added+' 筆')+line('雲端已有（不重複匯入）',e.present+' 筆')
    +(e.skipped?line('略過的疑似重複',e.skipped+' 筆'):'')
    +line('核對紀錄',report.reviews.added+' 新增 / '+report.reviews.present+' 已有')+line('報銷批次',report.batches.added+' 新增 / '+report.batches.present+' 已有')+line('固定支出',report.fixed.source+' 筆')+'</ul>'
    +(report.issueCount?'<div class="notice"><strong>'+report.issueCount+' 項需處理，未匯入任何資料</strong><ul>'+report.issues.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></div>':'')
    +(report.warnings.length?'<div class="notice"><ul>'+report.warnings.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></div>':'')
    +(verification?'<div class="notice '+(verification.ok?'neutral':'')+'"><strong>'+(verification.ok?'✓ 核對一致':'核對不一致，請保留備份並停止使用')+'</strong><br>雲端 '+verification.entries+' / '+verification.expectedEntries+' 筆，'+money(verification.total)+' / '+money(verification.expectedTotal)+'</div>':'');
  const ask=e.suspected>0&&!verification;
  $('importDuplicates').hidden=!ask;
  if(ask)$('importSuspected').textContent=e.suspected+' 筆與雲端既有支出內容完全相同：'+report.suspectedItems.join('；');
  const ready=!verification&&!report.issueCount&&!report.complete;
  $('importConfirmRow').hidden=!ready;$('importSubmit').hidden=!ready;
  $('importCancel').textContent=ready||(!verification&&report.issueCount)?'取消':'完成';
  if(report.complete&&!verification)$('importReport').innerHTML+='<div class="notice neutral"><strong>✓ 全部資料已在雲端，不需再匯入</strong></div>';
}
async function openImport(source,label){
  if(busy)return;busy=true;
  try{
    const {report}=await request('/api/expenses',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'checkImport',source})});
    importSource=source;$('importForm').reset();$('importSourceLabel').textContent=label;renderImportReport(report);$('importDialog').showModal();
  }catch(e){error(e)}finally{busy=false}
}
$('legacyBackup').onclick=backupLegacy;
$('legacyBannerGo').onclick=()=>{go('export');$('legacyTools').scrollIntoView({block:'start'})};
$('legacyImport').onclick=()=>{let legacy;try{legacy=readLegacy()}catch(e){error(e);return}if(!legacy)return;backupLegacy();openImport(legacy.source,'來源：此裝置的舊資料（原始備份已開始下載）')};
$('backupImport').onclick=()=>$('backupFile').click();
$('backupFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!f)return;
  try{let v;try{v=JSON.parse(await f.text())}catch{throw Error('這不是有效的 JSON 備份檔。')}
    if(!v||!Array.isArray(v.custom))throw Error('備份檔缺少支出資料，未匯入。');
    if(v.source==='cloud-preview'&&!preview)throw Error('這是 Preview 測試備份，不可匯入正式帳務。');
    await openImport({kind:'backup',custom:v.custom,ledger:v.ledger||{reviews:{},batches:[]},seed:v.seed||null},'來源：'+f.name)}catch(err){error(err)}
};
$('importCancel').onclick=()=>$('importDialog').close();
$('importForm').onsubmit=async e=>{e.preventDefault();if(!$('importConfirm').checked||!importSource)return;
  const choice=q('[name=duplicates]:checked')?.value;
  if(!$('importDuplicates').hidden&&!choice){alert('請先選擇如何處理疑似重複的支出。');return}
  $('importSubmit').disabled=true;
  const data=await mutate({action:'import',source:importSource,...(choice?{duplicates:choice}:{}),device:navigator.userAgent.slice(0,200)});
  $('importSubmit').disabled=false;
  if(data){renderImportReport(data.report,data.verification);refresh();toast(data.verification.ok?'已匯入並核對一致':'匯入核對不一致')}
};

/* ---------- 僅 Preview：測試帳本工具 ---------- */
$('loadDemo').onclick=async()=>{if(!preview||!confirm('載入虛構測試資料？不會影響正式帳務。'))return;const ok=await mutate({action:'loadDemo'});if(ok){go('reimburse');setSub('pending');toast('已載入 Preview 示意資料')}};
$('resetPreview').onclick=async()=>{if(!preview||!confirm('清空 Preview 測試帳本？所有裝置的 Preview 資料都會清除，正式帳務不受影響。'))return;const ok=await mutate({action:'resetPreview'});if(ok){resetForm();refresh();toast('已清空 Preview 測試帳本')}};
function parseCsv(text){const data=text.replace(/^\ufeff/,'');let records=[],row=[],field='',quoted=false;for(let i=0;i<data.length;i++){const c=data[i];if(quoted){if(c==='"'){if(data[i+1]==='"'){field+='"';i++}else quoted=false}else field+=c}else if(c==='"'&&field==='')quoted=true;else if(c===','){row.push(field);field=''}else if(c==='\r'||c==='\n'){if(c==='\r'&&data[i+1]==='\n')i++;row.push(field);if(row.some(Boolean))records.push(row);row=[];field=''}else field+=c}if(quoted)throw Error('CSV 引號未關閉。');if(field||row.length){row.push(field);if(row.some(Boolean))records.push(row)}return records}
$('importCsv').onclick=()=>{if(preview)$('csvFile').click()};
$('csvFile').onchange=async e=>{const f=e.target.files[0];e.target.value='';if(!preview||!f)return;
 try{if(f.size>5*1024*1024)throw Error('檔案過大。');const [header,...data]=parseCsv(await f.text());if(!header||header.length!==5||!['日期','項目','金額','付款方式','備註'].every(v=>header.includes(v)))throw Error('請使用正式站原版「支出明細 CSV」（五個欄位），新版含報銷資料的 CSV 不可匯入以免遺失狀態。');
 const list=data.map((row,i)=>{const get=k=>row[header.indexOf(k)],date=get('日期'),item=get('項目'),amount=Number(get('金額')),payment=get('付款方式'),note=get('備註')||'';if(row.length!==header.length||!validDate(date)||!item?.trim()||!Number.isSafeInteger(amount)||amount<1||!['公司轉帳','個人代墊'].includes(payment))throw Error('第 '+(i+2)+' 列資料不符合格式，未匯入任何項目。');return {date,item,amount,payment,note}});if(!list.length)throw Error('CSV 沒有明細。');
 await openImport({kind:'csv',custom:list},'來源：'+f.name+'（只匯入 Preview 測試帳本）');
 }catch(err){error(err)}
};
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')sync()});
window.addEventListener('online',()=>sync());window.addEventListener('pageshow',e=>{if(e.persisted)sync()});
setInterval(()=>{if(document.visibilityState==='visible')sync()},20000);
$('logout').onclick=async()=>{await fetch('/api/admin-auth',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'logout'})}).catch(()=>{});location.href='/admin/'};
async function auth(){
  try{const r=await fetch('/api/admin-auth',{cache:'no-store',credentials:'same-origin'});if(!r.ok){location.href='/admin/';return}}
  catch{alert('無法連線，請檢查網路後重新整理。未修改任何資料。');return}
  try{apply(await request('/api/expenses'))}catch(e){
    // 雲端未就緒時不可顯示 0 元假象，也不可退回本機記帳；只保留匯出與舊資料備份。
    $('app').classList.add('cloud-offline');$('app').hidden=false;resetForm();go('export');
    $('storageNotice').classList.add('sync-failed');$('storageNotice').textContent=e.message+' 目前不能新增或查看支出；此裝置的舊資料未變更，仍可下載備份。';
    return;
  }
  $('previewTools').hidden=!preview;syncStatus(true);
  resetForm();if(window.matchMedia?.('(min-width:760px)').matches)go('records');else go('add');$('app').hidden=false;
}
auth();
})();
