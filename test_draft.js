const fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process'),{JSDOM}=require('jsdom');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'sd-')),PORT=19600+Math.floor(Math.random()*300),base=`http://localhost:${PORT}`;
for(const f of ['server.js','skating.js','import-entries.js','admin.html','judge.html','print.html'])fs.copyFileSync(f,path.join(tmp,f));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const call=async(p,b)=>(await fetch(base+p,b===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)})).json();
(async()=>{const srv=spawn(process.execPath,['server.js'],{cwd:tmp,env:{...process.env,PORT}});await sleep(800);let bad=0;
try{const entries=[];for(let i=1;i<=8;i++)entries.push({no:i,reg:'R'+i,male:'M'+i,female:'F'+i});
await call('/api/admin/event',{parsed:{entries,meta:{competition:'t',category:'t',section:'Standard'},source:'t'}});
await call('/api/admin/round/start',{name:'決勝',type:'rank',dances:['ワルツ','タンゴ'],couples:[1,2,3,4]});
const store={};
const open=async()=>{const dom=await JSDOM.fromURL(base+'/judge.html?judge=A',{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w){w.fetch=(u,o)=>fetch(new URL(u,base),o);Object.defineProperty(w,'localStorage',{value:{getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=v}}});}});await sleep(900);return dom.window;};
let w=await open();const tap=el=>el.dispatchEvent(new w.MouseEvent('click',{bubbles:true}));
// 背番号3→1位, 背番号1→2位
const nums=()=>[...w.document.querySelectorAll('.grid .btn')];const boxes=()=>[...w.document.querySelectorAll('.rb')];
tap(nums().find(b=>b.textContent==='3'));tap(boxes()[0]);tap(nums().find(b=>b.textContent==='1'));tap(boxes()[1]);
console.log('入力後',boxes().map(b=>b.querySelector('.rn').textContent).join(','));w.close();
w=await open();console.log('リロード後',[...w.document.querySelectorAll('.rb')].map(b=>b.querySelector('.rn').textContent).join(','));
if([...w.document.querySelectorAll('.rb')].map(b=>b.querySelector('.rn').textContent).join(',')!=='3,1,,')bad=1;w.close();
}catch(e){console.log(e);bad=1}srv.kill();console.log(bad?'NG':'OK');fs.rmSync(tmp,{recursive:true,force:true});process.exit(bad)})();
