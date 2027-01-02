/* 後台共用頂部導覽：<header class="bar" data-page="…"> 內原有的按鈕會保留在右側 */
{
const pages=[['registrations','/admin/registrations/','報名與班級'],['expenses','/admin/expenses/','公司支出'],['guitar-care','/admin/guitar-care/','保養預約'],['groupbuy','/api/groupbuy-sso','團購訂單'],['articles','/admin/articles/','文章']];
const bar=document.querySelector('.bar');
bar.insertAdjacentHTML('afterbegin','<a class="bar-home" href="/admin/"><i aria-hidden="true">‹</i>管理中心</a><nav aria-label="後台功能">'+pages.map(([id,url,name])=>'<a href="'+url+'"'+(id===bar.dataset.page?' aria-current="page"':'')+'>'+name+'</a>').join('')+'</nav>');
}
