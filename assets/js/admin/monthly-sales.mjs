/* Monthly sales charts for Sales Analytics (admin 802, 29 Dec 2026).
   Reads only the compact daily rows the weekly chart already holds: no query of its own.
   Colours match the Overview channel card; the order keeps neighbouring bars apart for
   colour-blind readers, and the table below the charts carries every exact figure. */
export const MONTHLY_CHANNELS=[
  {key:'instore',label:'In-store',color:'#2f4937'},
  {key:'grabfood',label:'GrabFood',color:'#2a9d5c'},
  {key:'online',label:'Online Orders',color:'#3b8fd4'},
  {key:'foodpanda',label:'FoodPanda',color:'#d85f78'},
];
const UNTAGGED={key:'unclassified',label:'No channel',color:'#8d8379'};
const NAMES=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const cents=value=>Math.round((Number(value)||0)*100);

function shiftMonth(month,count){
  const index=Number(month.slice(0,4))*12+Number(month.slice(5,7))-1+count;
  return Math.floor(index/12)+'-'+String(index%12+1).padStart(2,'0');
}
// This month plus the previous 11: the most the server returns in one summary read.
export function rollingFromMonth(day){return shiftMonth(String(day).slice(0,7),-11);}

export function monthlySalesRows(days,endDay){
  const from=rollingFromMonth(endDay),last=endDay.slice(0,7),totals={};
  let firstDay='';
  Object.keys(days||{}).sort().forEach(day=>{
    const row=days[day]||{},month=day.slice(0,7);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||month<from||day>endDay)return;
    if(!firstDay&&(Number(row.orders)>0||cents(row.net)||cents(row.gross)))firstDay=day;
    if(!firstDay)return;
    const out=totals[month]||(totals[month]={net:0,channels:{}}),net=cents(row.net);
    let tagged=0;
    MONTHLY_CHANNELS.forEach(channel=>{
      const value=cents(row.channels&&row.channels[channel.key]&&row.channels[channel.key].net);
      out.channels[channel.key]=(out.channels[channel.key]||0)+value;tagged+=value;
    });
    // Anything without a known channel stays visible, so the channels always add up to net sales.
    out.channels.unclassified=(out.channels.unclassified||0)+net-tagged;
    out.net+=net;
  });
  if(!firstDay)return[];
  const rows=[],first=firstDay.slice(0,7),monthEnd=new Date(Date.UTC(Number(last.slice(0,4)),Number(last.slice(5,7)),0)).toISOString().slice(0,10);
  for(let month=first;month<=last;month=shiftMonth(month,1)){
    const total=totals[month]||{net:0,channels:{}},channels={};
    MONTHLY_CHANNELS.concat(UNTAGGED).forEach(channel=>{channels[channel.key]=(total.channels[channel.key]||0)/100;});
    rows.push({month,net:total.net/100,channels,opening:month===first&&first>from&&firstDay.slice(8)!=='01',toDate:month===last&&endDay<monthEnd});
  }
  return rows;
}

function compact(value){
  const n=Number(value)||0,trim=(x,d)=>String(Number(x.toFixed(d)));
  if(n>=999500)return'₱'+trim(n/1000000,2)+'M';
  if(n>=1000)return'₱'+trim(n/1000,n<99950?1:0)+'K';
  return'₱'+Math.round(n);
}
const monthName=row=>NAMES[Number(row.month.slice(5,7))-1]+' '+row.month.slice(0,4);
const flag=row=>row.opening?'Opening':row.toDate?'To date':'';
const share=(value,total)=>total>0?(value/total*100).toFixed(1)+'%':'0%';

const axisLabel=(row,index)=>{
  const note=flag(row),year=index===0||row.month.endsWith('-01')?' '+row.month.slice(0,4):'';
  return'<span>'+NAMES[Number(row.month.slice(5,7))-1]+year+(note?'<small>'+note+'</small>':'')+'</span>';
};
const sayMonth=(row,value,peso)=>monthName(row)+': '+peso(value)+(flag(row)?' ('+flag(row).toLowerCase()+')':'');

// One bar per month, used for total sales and for each channel's own panel.
function monthBars(rows,label,color,valueOf,peso){
  const max=Math.max(1,...rows.map(valueOf));
  return'<div class="az-month-bars'+(rows.length>7?' az-month-many':'')+'" role="img" aria-label="'+label+'. '+rows.map(row=>sayMonth(row,valueOf(row),peso)).join('; ')+'">'+rows.map((row,index)=>{
    const value=valueOf(row),height=value>0?Math.max(.01,value/max):0;
    return'<div class="az-month-col" title="'+sayMonth(row,value,peso)+'"><div class="az-month-plot"><b>'+compact(value)+'</b><i style="--h:'+height.toFixed(4)+';background:'+color+'"></i></div>'+axisLabel(row,index)+'</div>';
  }).join('')+'</div>';
}

// Round axis steps (1, 2 or 5 times a power of ten), at most five of them.
export function axisSteps(max){
  const rough=Math.max(1,max)/4,power=10**Math.floor(Math.log10(rough)),step=[1,2,5,10].map(n=>n*power).find(n=>n>=rough);
  return Array.from({length:Math.ceil(Math.max(1,max)/step)+1},(_,index)=>index*step);
}

// Channels side by side inside each month, on one shared scale.
function groupedBars(rows,series,peso){
  const steps=axisSteps(Math.max(...rows.flatMap(row=>series.map(x=>row.channels[x.key])))),top=steps.at(-1);
  const say=row=>monthName(row)+(flag(row)?' ('+flag(row).toLowerCase()+')':'')+': '+series.map(x=>x.label+' '+peso(row.channels[x.key])).join(', ');
  return'<div class="az-group" role="img" aria-label="Net sales by channel, side by side per month. '+rows.map(say).join('; ')+'"><div class="az-group-axis">'+steps.map(step=>'<span style="--h:'+(step/top).toFixed(4)+'">'+compact(step)+'</span>').join('')+'</div><div class="az-month-bars">'+rows.map((row,index)=>'<div class="az-month-col"><div class="az-group-plot">'+series.map(x=>{
    const value=row.channels[x.key];
    return'<i title="'+monthName(row)+' · '+x.label+': '+peso(value)+'" style="--h:'+(value>0?Math.max(.006,value/top):0).toFixed(4)+';background:'+x.color+'"></i>';
  }).join('')+'</div>'+axisLabel(row,index)+'</div>').join('')+'</div></div>';
}

export function monthlySalesHtml(rows,peso){return monthBars(rows,'Net sales per month','#b08d57',row=>row.net,peso);}

export function monthlyChannelHtml(rows,peso){
  const series=MONTHLY_CHANNELS.concat(rows.some(row=>cents(row.channels.unclassified))?[UNTAGGED]:[]);
  const sum=key=>rows.reduce((total,row)=>total+cents(key?row.channels[key]:row.net),0)/100;
  // data-ch names the channel on phones, where each month becomes a block without a header row.
  const cell=(x,value,total)=>'<td data-ch="'+x.label+'"><span>'+peso(value)+'<small>'+share(value,total)+'</small></span></td>';
  const legend='<div class="az-month-key">'+series.map(x=>'<span><i style="background:'+x.color+'"></i>'+x.label+'</span>').join('')+'</div>';
  const panels='<div class="az-weekly-context az-channel-note">Each channel month by month. Every panel has its own scale, so compare months inside a panel, not bar heights between panels.</div><div class="az-channel-panels">'+series.map(x=>'<div><h4><i style="background:'+x.color+'"></i>'+x.label+'</h4>'+monthBars(rows,x.label+' net sales per month',x.color,row=>row.channels[x.key],peso)+'</div>').join('')+'</div>';
  const table='<table class="az-month-table"><thead><tr><th scope="col">Month</th>'+series.map(x=>'<th scope="col">'+x.label+'</th>').join('')+'<th scope="col">Total</th></tr></thead><tbody>'
    +rows.map(row=>'<tr><th scope="row">'+monthName(row)+(flag(row)?'<small>'+flag(row)+'</small>':'')+'</th>'+series.map(x=>cell(x,row.channels[x.key],row.net)).join('')+'<td><b>'+peso(row.net)+'</b></td></tr>').join('')
    +'</tbody><tfoot><tr><th scope="row">Total</th>'+series.map(x=>cell(x,sum(x.key),sum())).join('')+'<td><b>'+peso(sum())+'</b></td></tr></tfoot></table>';
  return legend+groupedBars(rows,series,peso)+panels+table;
}
