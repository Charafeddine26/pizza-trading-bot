const $=id=>document.getElementById(id);
let state=null,dirty=false,tab=localStorage.getItem('pizza-tab')||'wallet',initial=true;
const form=$('settings-form');
const numeric=new Set(['slippageBps','maxImpactBps','cooldownSeconds','rearmBps','maxQuoteAgeSeconds','maxBlockAgeSeconds','pollSeconds','maxTrades','maxRuntimeMinutes']);
const fmt=(v,d=4)=>Number(v).toLocaleString(undefined,{maximumFractionDigits:d});
const price=v=>Number(v).toLocaleString(undefined,{minimumFractionDigits:6,maximumFractionDigits:9});
const units=(v,d)=>{const s=String(v).padStart(d+1,'0');return `${s.slice(0,-d)}.${s.slice(-d)}`;};
function notify(message,error=false){$('toast').textContent=message;$('toast').className=`notice${error?' warning':''}`;$('toast').hidden=false;clearTimeout(notify.timer);notify.timer=setTimeout(()=>$('toast').hidden=true,12000);}
async function action(path,data={}){
  if(!state)throw Error('Wait for the local desk to connect.');
  const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':state.csrf},body:JSON.stringify(data)});
  const result=await r.json();if(!r.ok)throw Error(result.error||'Action failed.');await refresh();return result;
}
function handle(id,fn){$(id).addEventListener('click',async()=>{const button=$(id);button.disabled=true;try{await fn();}catch(error){notify(error.message,true);}finally{button.disabled=false;}});}
function selectTab(value){
  tab=value;localStorage.setItem('pizza-tab',value);
  for(const b of document.querySelectorAll('[data-tab]'))b.classList.toggle('active',b.dataset.tab===value);
  for(const e of document.querySelectorAll('.tab-panel'))e.hidden=e.id!==`tab-${value}`;
  const text={wallet:['Wallet setup','Start with your wallet.','A dedicated account. A clear budget. Everything stays local.'],strategy:['Your strategy','Set your rules.','Choose the prices, amounts and limits. Test the whole loop first.'],activity:['Activity','See every decision.','Quotes, simulated fills and live transaction status in one place.']}[value];
  $('page-name').textContent=text[0];$('heading').textContent=text[1];$('subheading').textContent=text[2];
}
for(const b of document.querySelectorAll('[data-tab]'))b.addEventListener('click',()=>selectTab(b.dataset.tab));
for(const b of document.querySelectorAll('[data-go]'))b.addEventListener('click',()=>selectTab(b.dataset.go));
selectTab(['wallet','strategy','activity'].includes(tab)?tab:'wallet');
function loadForm(config){for(const [key,value]of Object.entries(config)){const input=form.elements.namedItem(key);if(input)input.value=value;}dirty=false;}
form.addEventListener('input',event=>{if(event.target.name)dirty=true;});
form.addEventListener('change',event=>{if(event.target.name)dirty=true;});
form.addEventListener('submit',async event=>{
  event.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;
  try{const config={};for(const [k,v]of new FormData(form))config[k]=numeric.has(k)?Number(v):v.trim();await action('/api/config',config);dirty=false;loadForm(state.config);notify('Settings saved. Simulation is paused.');}
  catch(error){notify(error.message,true);}finally{button.disabled=false;}
});
handle('create-wallet',()=>action('/api/wallet/create'));
handle('check-wallet',()=>action('/api/wallet/check'));
handle('show-backup',()=>action('/api/wallet/backup'));
handle('use-local',()=>{if(!state.localWallet.exists)throw Error('Create a local wallet first.');form.elements.namedItem('walletAddress').value=state.localWallet.address;form.elements.namedItem('walletKind').value='dedicated';dirty=true;selectTab('strategy');notify('Local address added. Save settings to use it.');});
handle('copy-address',async()=>{await navigator.clipboard.writeText(state.localWallet.address);notify('Public address copied. Only send funds on Robinhood Chain.');});
handle('start-sim',async()=>{if(dirty)throw Error('Save your settings before starting.');await action('/api/simulation/start');selectTab('activity');});
handle('pause-sim',()=>action('/api/simulation/pause'));
handle('reset-sim',async()=>{if(dirty)throw Error('Save settings before resetting.');if(!confirm('Reset this market source’s virtual balances and simulation history? Real funds are unaffected.'))return;await action('/api/simulation/reset');notify('Virtual balances reset.');});
handle('review-live',async()=>{if(dirty)throw Error('Save settings before reviewing.');await action('/api/live/review',{confirm:$('review-confirm').checked});notify('Live settings reviewed. No allowances or trades sent.');});
handle('prepare-live',async()=>{if(dirty)throw Error('Save and review settings first.');await action('/api/live/prepare',{phrase:$('live-phrase').value});$('live-phrase').value='';selectTab('activity');notify('Separate allowance process launched. Read the Mac confirmation before continuing.');});
handle('start-live',async()=>{if(dirty)throw Error('Save and review settings first.');await action('/api/live/start',{phrase:$('live-phrase').value});$('live-phrase').value='';selectTab('activity');notify('Separate live runner launched. Confirm and unlock locally to proceed.');});
handle('stop-live',async()=>{await action('/api/live/stop');notify('Stop requested. Any transaction already broadcast may still complete.');});
handle('quick-stop',async()=>{await action('/api/live/stop');notify('Stop requested. Any transaction already broadcast may still complete.');});
handle('export-activity',()=>{const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),config:state.config,ledger:state.ledger,liveLedger:state.liveLedger},null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='pizza-activity.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);});
handle('demo-preset',()=>{loadForm({...state.config,source:'demo',buyBelow:'0.0019',sellAbove:'0.0021',buyUsdg:'10',sellPizza:'1000',maxSpendUsdg:'50',paperUsdg:'100',paperPizza:'10000',ethUsdg:'2500',paperEth:'0.01'});dirty=true;notify('Synthetic demo example loaded, including an assumed ETH value. Save, reset virtual balances, then run.');});
function chart(points){
  const canvas=$('chart'),ctx=canvas.getContext('2d'),w=canvas.clientWidth,h=66,scale=devicePixelRatio||1;
  canvas.width=w*scale;canvas.height=h*scale;ctx.scale(scale,scale);ctx.clearRect(0,0,w,h);
  if(!points.length)return;const values=points.map(x=>x.spot),min=Math.min(...values),max=Math.max(...values),span=Math.max(max-min,min*.001);
  const coords=values.map((v,i)=>[i*w/Math.max(1,values.length-1),h-8-(v-min)/span*(h-16)]);
  if(coords.length===1)coords.push([w,coords[0][1]]);
  const gradient=ctx.createLinearGradient(0,0,0,h);gradient.addColorStop(0,'#f7985524');gradient.addColorStop(1,'#f7985500');
  ctx.beginPath();ctx.moveTo(0,h);for(const [x,y]of coords)ctx.lineTo(x,y);ctx.lineTo(w,h);ctx.fillStyle=gradient;ctx.fill();ctx.beginPath();coords.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.lineWidth=1.5;ctx.strokeStyle='#f79855';ctx.stroke();
}
function render(){
  const s=state,c=s.config;if(initial){loadForm(c);initial=false;}
  $('source-badge').textContent=c.source==='demo'?'SYNTHETIC DEMO':'ROBINHOOD CHAIN';
  $('mode-badge').textContent=s.liveActive?'LIVE PROCESS ACTIVE':s.running?'SIMULATION RUNNING':'SIMULATION ONLY';$('mode-badge').className=`badge ${s.liveActive?'live':'safe'}`;
  $('quick-stop').hidden=!s.liveActive;
  const stale=s.market&&Date.now()-s.market.blockTime>c.maxBlockAgeSeconds*1000;
  $('price').replaceChildren(document.createTextNode(s.market?price(s.market.spot):'—'));const suffix=document.createElement('span');suffix.textContent='USDG';$('price').append(suffix);
  $('price-detail').textContent=s.market?(c.source==='demo'?'Synthetic price cycle · example only':`Pool spot · block ${fmt(s.market.block,0)}${stale?' · STALE':''}`):'No fresh on-chain price available';
  $('refresh-status').textContent=s.busy?'Refreshing executable quotes…':s.market?`Updated ${new Date(s.market.at).toLocaleTimeString()}`:'Waiting for market data';
  for(const side of ['buy','sell']){const q=s.quotes[side];$(`${side}-quote`).textContent=q&&q.gasUsdg!==null?price(q.effective):'—';$(`${side}-foot`).textContent=q?`${q.gasUsdg===null?'Gas valuation missing · ':''}Size impact ${fmt(q.impactBps/100,2)}% · gas budget ${fmt(q.gasEth,8)} ETH`:'Quote unavailable · actions blocked';}
  $('market-error').hidden=!s.error&&!stale;$('market-error').textContent=stale?'Market data is stale. Orders are blocked.':s.error||'';
  chart(s.history);
  $('wallet-empty').hidden=s.localWallet.exists;$('wallet-ready').hidden=!s.localWallet.exists;
  $('wallet-status').textContent=s.localWallet.exists?'ENCRYPTED · LOCAL':'NO WALLET';
  $('local-address').textContent=s.localWallet.address||'';
  const checked=s.backupChecked?.address===s.localWallet.address;
  $('backup-status').textContent=checked?'Password verified. Keep a separate backup of the encrypted wallet file and password.':'Back up the encrypted wallet file, then check that your password decrypts it before funding.';
  $('wallet-job').hidden=!s.walletJob.message;$('wallet-job').textContent=s.walletJob.message;
  for(const key of ['eth','usdg','pizza'])$(`balance-${key}`).textContent=s.wallet?fmt(s.wallet[key],key==='eth'?7:2):'—';
  $('balance-context').textContent=s.wallet?`${s.wallet.kind} · ${s.wallet.address.slice(0,8)}…${s.wallet.address.slice(-6)}`:'No public wallet selected';
  $('paper-usdg').textContent=fmt(s.ledger.usdgFormatted,4);$('paper-pizza').textContent=fmt(s.ledger.pizzaFormatted,2);$('paper-eth').textContent=fmt(s.ledger.ethFormatted,8);$('paper-spent').textContent=`${fmt(s.ledger.spentFormatted,4)} / ${fmt(c.maxSpendUsdg,2)}`;
  $('engine-status').textContent=s.message;$('orders-empty').hidden=s.ledger.orders.length>0;
  const rows=s.ledger.orders.slice().reverse().map(order=>{const row=document.createElement('tr'),q=order.quote;const values=[new Date(order.at).toLocaleTimeString(),order.side.toUpperCase(),`${fmt(units(q.amountIn,order.side==='buy'?6:18))} ${order.side==='buy'?'USDG':'PIZZA'}`,`${fmt(units(q.minOut,order.side==='buy'?18:6))} ${order.side==='buy'?'PIZZA':'USDG'}`,order.source==='demo'?'SIMULATED · DEMO':'SIMULATED'];values.forEach((value,i)=>{const td=document.createElement('td');td.textContent=value;if(i===1)td.className=order.side;row.append(td);});return row;});$('orders').replaceChildren(...rows);
  $('review-status').textContent=s.review?(s.review.matches&&Date.now()-s.review.at<3600000?`Review valid · ${new Date(s.review.at).toLocaleTimeString()}`:'Settings changed or review expired. Review again.'):'No live review saved.';
  $('live-status').textContent=s.live.status||'Live runner off';
  const liveLines=[`Process: ${s.liveActive?'running':'off'}`,`Cumulative buys: ${fmt(units(s.liveLedger?.spent||'0',6))} USDG`,`Gas used: ${fmt(units(s.liveLedger?.gasSpent||'0',18),8)} ETH`];
  for(const a of s.wallet?.allowances||[]){const token=a.token.toUpperCase(),d=a.token==='usdg'?6:18;liveLines.push(`${token} router allowance: ${fmt(units(a.permit2ToRouter,d))} ${token}`,`  Expiry: ${a.expiresAt?new Date(a.expiresAt).toLocaleString():'not set'}`);}
  if(s.liveLedger?.pending)liveLines.push(`Pending: ${s.liveLedger.pending.hash}`);
  for(const tx of s.liveLedger?.transactions?.slice(-8)||[])liveLines.push(`${tx.status} · ${tx.kind} · ${tx.hash}`);
  $('live-detail').textContent=liveLines.join('\n');
  $('footer-state').textContent=c.source==='demo'?'Synthetic demo · no real price feed':s.liveActive?'Live process active · use Stop to halt new transactions':'Local market reads · trades are simulated';
  $('create-wallet').disabled=s.walletJob.running||s.liveActive;$('check-wallet').disabled=s.walletJob.running||s.liveActive;
}
async function refresh(){try{const r=await fetch('/api/state',{cache:'no-store'});if(!r.ok)throw Error('Unable to read local state.');state=await r.json();render();}catch(error){$('refresh-status').textContent='Local desk disconnected';$('market-error').hidden=false;$('market-error').textContent=error.message;}}
await refresh();setInterval(refresh,2000);window.addEventListener('resize',()=>state&&chart(state.history));
