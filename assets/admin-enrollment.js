{
const $=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const TZ='Asia/Taipei',SIZE=LUBY_DEFAULT_SEATS,keyOf=LUBY_CLASS_KEY;
const taipei=(d,o)=>new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',...o}).format(d);
const ISO=/^\d{4}-\d\d-\d\dT/;

/* Google 試算表可能把 21:00、1/5 存成日期格式，先還原成班表寫法再比對 */
function clock(v){v=String(v??'');if(ISO.test(v))return taipei(new Date(v),{hour:'2-digit',minute:'2-digit'});const m=/(\d{1,2}):(\d\d)/.exec(v);return m?m[1].padStart(2,'0')+':'+m[2]:v.trim()}
function monthDay(v){v=String(v??'').trim();if(ISO.test(v))return taipei(new Date(v),{month:'numeric',day:'numeric'}).split('/').reverse().map(Number).join('/');const m=/^(?:\d{4}[/-])?(\d{1,2})[/-](\d{1,2})$/.exec(v);return m?Number(m[1])+'/'+Number(m[2]):''}
const isTest=r=>/test|測試/i.test([r['姓名'],r['電話'],r['備註'],r['來源']].join(' '));
const date=r=>{const d=new Date(r['報名日期']);return isNaN(d)?null:d};
const starts=new Set(LUBY_CLASSES.map(c=>c.startDate));
function classOf(r){
  if(r['報名類型']!=='團體班')return null;
  const start=monthDay(r['開課日']),time=clock(r['時間']),day=String(r['星期']??'').trim(),teacher=String(r['老師']??'').trim();
  return LUBY_CLASSES.find(c=>c.startDate===start&&c.day===day&&c.time===time&&c.teacher===teacher)||null;
}

let live=null,rows=null,people=new Map(),selected=new Set(),opened=new Set(),view=location.hash==='#people'?'people':'classes',day='',busy=false,timer;
const entry=c=>live?.[keyOf(c)],seatsOf=c=>entry(c)?entry(c).seats:c.seats??SIZE,countOf=c=>rows?people.get(c)?.size||0:null;
const title=c=>c.day+' '+c.time+' '+c.name,groupOf=c=>c.type==='winter'?'寒期班':c.day;
const suggested=c=>Math.max(0,SIZE-(countOf(c)||0));
// 店長沒調整過、且剩餘名額大於「6 − 已報名」的班才建議帶入
const toSync=()=>live&&rows?LUBY_CLASSES.filter(c=>!entry(c)?.manual&&countOf(c)&&seatsOf(c)!==null&&seatsOf(c)>suggested(c)):[];
function toast(t){$('toast').textContent=t;$('toast').hidden=false;clearTimeout(timer);timer=setTimeout(()=>$('toast').hidden=true,3500)}
function problem(id,t){$(id).textContent=t||'';$(id).hidden=!t}

function renderHero(){
  const full=LUBY_CLASSES.filter(c=>seatsOf(c)===0).length,week=Date.now()-7*864e5;
  $('sumSeats').textContent=live?LUBY_CLASSES.reduce((n,c)=>n+(seatsOf(c)||0),0):'–';$('sumFull').textContent=live?full:'–';
  $('sumNew').textContent=rows?rows.filter(r=>!isTest(r)&&date(r)>=week).length:'–';
  $('tabClasses').textContent=LUBY_CLASSES.length;$('tabPeople').textContent=rows?rows.length:'';
  document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.view===view));
  $('classes').hidden=view!=='classes';$('people').hidden=view!=='people';
}
function renderClasses(){
  const off=!live||busy?' disabled':'',sync=toSync(),groups=new Map();
  $('sync').hidden=!sync.length;$('syncTitle').textContent=sync.length+' 個班已有人報名';$('syncApply').disabled=busy;
  const chips=['',...new Set(LUBY_CLASSES.map(groupOf)),'full'];
  $('days').innerHTML=chips.map(d=>'<button type="button" data-day="'+esc(d)+'" aria-pressed="'+(d===day)+'">'+(d===''?'全部':d==='full'?'額滿':esc(d))+'</button>').join('');
  for(const [i,c] of LUBY_CLASSES.entries()){if(day==='full'?seatsOf(c)!==0:day&&groupOf(c)!==day)continue;const g=groupOf(c);if(!groups.has(g))groups.set(g,[]);groups.get(g).push([c,i])}
  $('classList').innerHTML=[...groups].map(([g,list])=>'<section class="day"><h2>'+esc(g)+'<small>'+list.length+' 班</small></h2><div class="rows">'+list.sort((a,b)=>a[0].time.localeCompare(b[0].time)).map(([c,i])=>{
    const n=seatsOf(c),taken=n===null?0:Math.max(0,SIZE-n),count=countOf(c),name=esc(title(c)+' '+c.teacher);
    return '<div class="class'+(n===0?' full':'')+'" data-i="'+i+'"><time>'+esc(c.time)+'</time><b>'+esc(c.name)+'</b>'+
      '<div class="step"><button type="button" data-step="-1" aria-label="'+name+' 減一個名額"'+(n?off:' disabled')+'>−</button><input type="number" inputmode="numeric" min="0" max="99" value="'+(n??'')+'" placeholder="不限" aria-label="'+name+' 剩餘名額"'+off+'><button type="button" data-step="1" aria-label="'+name+' 加一個名額"'+(n===null||n>=99?' disabled':off)+'>＋</button></div>'+
      '<div class="meta"><span class="strings" aria-hidden="true">'+Array.from({length:SIZE},(_,k)=>'<i'+(k<taken?' class="on"':'')+'></i>').join('')+'</span><div class="info"><span>'+esc(c.teacher+(c.type==='winter'?'・'+c.day:''))+'</span>'+(count?'<button type="button" class="names" aria-label="查看 '+name+' 的報名名單">名單 '+count+' 人 ›</button>':count===0?'<span>尚無報名</span>':'')+'</div></div>'+
      '<button type="button" class="toggle"'+off+'>'+(n===0?'額滿・重新開放':'設為額滿')+'</button></div>'}).join('')+'</div></section>').join('')||'<p class="empty">目前沒有額滿的班級。</p>';
  // 開課日符合本期、卻對不到班級的報名，提醒人工確認
  const lost=rows?rows.filter(r=>r['報名類型']==='團體班'&&!isTest(r)&&!classOf(r)&&(starts.has(monthDay(r['開課日']))||!monthDay(r['開課日'])&&date(r)>=Date.now()-45*864e5)).length:0;
  $('unmatched').textContent=lost?'有 '+lost+' 筆報名對不到目前班表，未計入人數，請到報名名單確認。':'';
}
const money=v=>{if(v===''||v==null)return '';const n=Number(String(v).replace(/,/g,''));return Number.isFinite(n)?'NT$'+n.toLocaleString('zh-TW'):String(v)};
const schedule=r=>[r['星期'],clock(r['時間']),r['老師']].filter(Boolean).join(' ');
function visible(){
  const q=$('search').value.trim().toLowerCase(),type=$('type').value,days=Number($('period').value),cls=LUBY_CLASSES[$('classFilter').value];
  const today=new Date(taipei(new Date(),{year:'numeric',month:'2-digit',day:'2-digit'}).split('/').reverse().join('-')+'T00:00:00+08:00').getTime();
  return rows.filter(r=>(!type||(type==='test'?isTest(r):r['報名類型']===type))&&(!cls||classOf(r)===cls)&&(!days||date(r)>=today-(days-1)*864e5)&&(!q||Object.entries(r).some(([k,v])=>k!=='資料ID'&&String(v??'').toLowerCase().includes(q))||schedule(r).toLowerCase().includes(q)));
}
function renderPeople(){
  const keep=$('classFilter').value;
  $('classFilter').innerHTML='<option value="">全部班級</option>'+LUBY_CLASSES.map((c,i)=>'<option value="'+i+'">'+esc(title(c)+' '+c.teacher)+(countOf(c)?'（'+countOf(c)+'）':'')+'</option>').join('');$('classFilter').value=keep;
  if(!rows){$('peopleCount').textContent=$('peopleProblem').hidden?'正在讀取報名名單…':'';$('peopleList').innerHTML='';return}
  const list=visible();$('peopleCount').textContent=list.length===rows.length?'共 '+rows.length+' 筆':'符合 '+list.length+' 筆，共 '+rows.length+' 筆';
  $('peopleList').innerHTML=list.map(r=>{
    const id=String(r['資料ID']||''),i=rows.indexOf(r),d=date(r),open=opened.has(r),phone=String(r['電話']||'');
    const field=(l,v,w)=>v===''||v==null?'':'<div'+(w?' class="wide"':'')+'><dt>'+l+'</dt><dd>'+esc(v)+'</dd></div>';
    return '<article class="person'+(selected.has(id)?' picked':'')+'" data-i="'+i+'"><div class="line"><label class="pick"><input type="checkbox" aria-label="選取 '+esc(r['姓名'])+'"'+(selected.has(id)?' checked':'')+(id?'':' disabled')+'></label>'+
      '<button type="button" class="open" aria-expanded="'+open+'"><strong>'+esc(r['姓名']||'未填姓名')+'</strong><span class="what">'+esc([r['班級名稱']||r['報名類型']||'未分類',schedule(r)].filter(Boolean).join('　'))+'</span><span class="when">'+esc(d?taipei(d,{month:'numeric',day:'numeric'}).split('/').reverse().map(Number).join('/')+' '+taipei(d,{hour:'2-digit',minute:'2-digit'}):r['報名日期'])+'</span><span class="pay">'+esc(money(r['應付金額']))+'</span></button></div>'+
      (open?'<div class="more"><dl><div><dt>電話</dt><dd><a href="tel:'+phone.replace(/\D/g,'')+'">'+esc(phone||'未填')+'</a></dd></div>'+field('類型',[r['報名類型'],r['學員類型']].filter(Boolean).join('・'))+field('開課日',monthDay(r['開課日'])||r['開課日'])+field('轉帳末碼',r['匯款後五碼'])+field('程度',r['班級程度']||r['程度需求'])+field('是否有吉他',r['是否有吉他'])+field('人數',r['人數'])+field('優惠',money(r['優惠']))+field('來源',r['來源'])+field('可上課時段',r['可上課時段'],1)+field('備註',r['備註'],1)+'</dl>'+(id?'<button type="button" class="trash">移至回收區</button>':'')+'</div>':'')+'</article>'}).join('')||'<p class="empty">沒有符合條件的報名。</p>';
  $('selection').hidden=!selected.size||view!=='people';$('selectedCount').textContent='已選 '+selected.size+' 筆';
}
function render(){renderHero();renderClasses();renderPeople();$('selection').hidden=!selected.size||view!=='people'}

async function call(url,options){
  let res,json;
  try{res=await fetch(url,{cache:'no-store',credentials:'same-origin',...options});json=await res.json()}catch{throw Error('連線中斷，請重新整理後再確認。')}
  if(res.status===401){location.href='/admin/';throw Error(json.error)}
  if(!json.ok)throw Object.assign(Error(json.error||'操作失敗，請稍後再試。'),{code:json.code});
  return json;
}
const post=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
async function loadSeats(){try{const j=await call('/api/class-seats');live=j.seats;$('preview').hidden=!j.preview;problem('seatProblem')}catch(e){live=null;problem('seatProblem',e.message)}render()}
async function loadPeople(){
  try{
    const j=await call('/api/admin-registrations');
    rows=(Array.isArray(j.rows)?j.rows:[]).sort((a,b)=>(date(b)||0)-(date(a)||0));opened.clear();people=new Map();
    for(const r of rows){const c=classOf(r);if(!c||isTest(r))continue;if(!people.has(c))people.set(c,new Set());people.get(c).add(String(r['姓名']).replace(/\s/g,'')+'|'+String(r['電話']).replace(/\D/g,'').replace(/^0/,''))}
    selected=new Set([...selected].filter(id=>rows.some(r=>String(r['資料ID'])===id)));
    problem('peopleProblem');$('updated').textContent='更新於 '+taipei(new Date(),{hour:'2-digit',minute:'2-digit'});
  }catch(e){if(!rows)$('updated').textContent='報名名單尚未讀取';problem('peopleProblem',e.message)}
  render();
}
async function load(){if(busy)return;$('reload').disabled=true;await Promise.all([loadSeats(),loadPeople()]);$('reload').disabled=false}
async function save(changes,done){
  if(busy||!live||!changes.length)return false;
  if(changes.some(([,n])=>!(Number.isInteger(n)&&n>=0&&n<=99))){toast('名額請輸入 0–99 的整數');render();return false}
  busy=true;render();toast('處理中…');
  try{live=(await call('/api/class-seats',post({items:changes.map(([c,seats])=>({key:keyOf(c),seats,version:entry(c)?.version||0}))}))).seats;toast(done);return true}
  catch(e){$('toast').hidden=true;if(e.code==='conflict')await loadSeats();alert(e.message);return false}
  finally{busy=false;render()}
}
const setOne=(c,n)=>n===seatsOf(c)?render():save([[c,n]],title(c)+'：'+(n?'剩 '+n+' 位':'已額滿'));
function show(v){view=v;history.replaceState(null,'',v==='people'?'#people':location.pathname);render();scrollTo(0,0)}

$('classList').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;const i=b.closest('.class').dataset.i,c=LUBY_CLASSES[i],n=seatsOf(c);
  if(b.dataset.step)return setOne(c,n+Number(b.dataset.step));
  if(b.classList.contains('toggle'))return setOne(c,n===0?Math.max(1,suggested(c)):0);
  for(const id of ['search','type','period'])$(id).value='';$('classFilter').value=i;show('people');
};
$('classList').onchange=e=>{const c=LUBY_CLASSES[e.target.closest('.class').dataset.i];if(e.target.value===''&&!e.target.validity.badInput)return render();setOne(c,e.target.validity.badInput?NaN:Number(e.target.value))};
$('days').onclick=e=>{const b=e.target.closest('button');if(b){day=b.dataset.day;const x=$('days').scrollLeft;renderClasses();$('days').scrollLeft=x}};
$('syncApply').onclick=()=>{const list=toSync();save(list.map(c=>[c,suggested(c)]),'已依名單更新 '+list.length+' 個班')};
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>show(b.dataset.view));
for(const id of ['search','classFilter','type','period'])$(id).oninput=()=>rows&&renderPeople();
$('peopleList').onclick=e=>{
  const box=e.target.closest('.person');if(!box)return;const r=rows[box.dataset.i];
  if(e.target.closest('.open')){opened.has(r)?opened.delete(r):opened.add(r);renderPeople();$('peopleList').querySelector('[data-i="'+box.dataset.i+'"] .open').focus()}
  if(e.target.closest('.trash'))trash([r]);
};
$('peopleList').onchange=e=>{const id=String(rows[e.target.closest('.person').dataset.i]['資料ID']);e.target.checked?selected.add(id):selected.delete(id);renderPeople()};
$('clearSelection').onclick=()=>{selected.clear();renderPeople()};
$('trashSelected').onclick=()=>trash(rows.filter(r=>selected.has(String(r['資料ID']))));
function trash(list){
  const release=new Map();for(const r of list){const c=classOf(r);if(c&&live&&seatsOf(c)!==null&&!isTest(r))release.set(c,(release.get(c)||0)+1)}
  const total=[...release.values()].reduce((a,b)=>a+b,0);
  $('trashNames').textContent=list.slice(0,6).map(r=>r['姓名']||'未填姓名').join('、')+(list.length>6?' 等':'')+'，共 '+list.length+' 筆';
  $('releaseRow').hidden=!total;$('releaseSeats').checked=true;$('releaseText').textContent='同時釋出 '+total+' 個名額（'+[...release.keys()].map(title).join('、')+'）';
  $('trashDialog').returnValue='';$('trashDialog').showModal();
  $('trashDialog').onclose=async()=>{
    if($('trashDialog').returnValue!=='ok'||busy)return;
    busy=true;render();toast('處理中…');
    try{await call('/api/admin-registrations',post({action:'trash',ids:list.map(r=>String(r['資料ID']))}));selected.clear()}
    catch(e){$('toast').hidden=true;busy=false;render();return alert(e.message)}
    busy=false;await loadSeats();
    if(total&&$('releaseSeats').checked)await save([...release].map(([c,n])=>[c,Math.min(99,seatsOf(c)+n)]),'已移至回收區，並釋出 '+total+' 個名額');else toast('已將 '+list.length+' 筆移至回收區');
    await loadPeople();
  };
}
$('reload').onclick=load;
const idle=()=>!document.hidden&&!busy&&!selected.size&&!opened.size&&!$('trashDialog').open&&!['INPUT','SELECT'].includes(document.activeElement?.tagName);
document.addEventListener('visibilitychange',()=>{if(idle())load()});setInterval(()=>{if(idle())load()},120000);
render();load();
}
