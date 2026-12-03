import {activate,read,save,session,values} from './storage.js';
import {api,base64,bytes,fresh,getThread,listPage,syncInbox} from './gmail.js';
import {bindings,chord,draftFor,labels,localHits,outgoing,titles} from './mail.js';
import {authorize,clientId,prepareLogin} from './auth.js';

const $=s=>document.querySelector(s);
const nav=$('#index'), rows=$('#rows'), sheet=$('#sheet'), dialog=$('#dialog');
const mobile=matchMedia('(max-width:760px)');
const channel=new BroadcastChannel('magicmail-session');
channel.onmessage=()=>location.reload();
let auth, demo=[], userLabels=[], saved=[], keys={...bindings}, later=[], localDrafts=[];
let box='INBOX',query='',items=[],selected=null,detail=null,draft=null,next='',pageEpoch=0,readEpoch=0;
let busy=false, fetching=false, lastSync=0, saveChain=Promise.resolve(), noticeTimer, loadError='';
let registration, bgStatus='', loginReady=false, keyCapture=null, syncTask;
function el(tag,cls='',text='') {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  node.textContent=text;
  return node;
}
function btn(label,fn,cls='',key='') {
  const b=el('button',cls,label);
  b.type='button'; b.addEventListener('click',()=>attempt(fn));
  if (key) b.append(el('kbd','',keyLabel(key)));
  return b;
}
function keyLabel(key) {
  return key.replace('Mod+',/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl ').replace('Delete','⌫').toUpperCase();
}
function message(error) { return error?.message || String(error); }
function attempt(fn) { Promise.resolve().then(fn).catch(e=>notify(message(e))); }
function notify(text,action,callback) {
  clearTimeout(noticeTimer);
  const notice=$('#notice');notice.replaceChildren(document.createTextNode(text));
  if (action) notice.append(btn(action,callback,'text-button'));
  noticeTimer=setTimeout(()=>notice.replaceChildren(),action?12000:7500);
}
const time=(date,full=false)=>new Intl.DateTimeFormat(undefined,full?{dateStyle:'medium',timeStyle:'short'}:
  new Date(date).toDateString()===new Date().toDateString()?{hour:'numeric',minute:'2-digit'}:{month:'short',day:'numeric'}).format(date);
const activeTitle=()=>box==='SEARCH'?query:labels[box]||userLabels.find(l=>l.id===box)?.name||box;
function pane(which,remember=true) {
  document.body.dataset.pane=which;
  $('#menu').textContent=which==='read'?'Back':which==='nav'?'Close':'Mailboxes';
  if (remember && mobile.matches && which!=='list' && history.state?.pane!==which) history.pushState({pane:which},'','#'+which);
}
async function back() {
  if (busy) return;
  if (draft) {await flushDraft();draft=null;}
  if (history.state?.pane) history.back();
  else pane('list',false);
  renderReader();
}
window.addEventListener('popstate',()=>{
  if (draft && !busy) {attempt(flushDraft);draft=null;}
  pane(history.state?.pane||'list',false);renderReader();
});
function drawNav() {
  nav.replaceChildren(); const commands=el('div');
  commands.append(btn('Search',openSearch,'item',keys.search),btn('New message',()=>compose('compose'),'item',keys.compose));nav.append(commands);
  const boxes=el('div');
  function boxButton(id,name) {
    const b=btn(name,()=>openBox(id),'item'+(id===box?' is-current':''));
    if (id===box) b.setAttribute('aria-current','page');
    let count=id==='LOCAL'?localDrafts.length:!auth && id==='INBOX'?demo.filter(r=>r.labels.includes('INBOX')&&r.labels.includes('UNREAD')).length:0;
    if (count) b.append(el('span','n',String(count)));return b;
  }
  for (const [id,name] of Object.entries(labels)) boxes.append(boxButton(id,name));
  nav.append(boxes);
  if (userLabels.length) {const group=el('div');group.append(el('h2','','Labels'));for (const l of userLabels) group.append(boxButton(l.id,l.name));nav.append(group);}
  if (saved.length) {const group=el('div');group.append(el('h2','','Saved searches'));for (const q of saved) group.append(btn(q,()=>openBox('SEARCH',q),'item'));nav.append(group);}
  const foot=el('div','foot');
  foot.append(btn(auth?(fresh(auth)?'Settings':'Reconnect Gmail'):'Connect Gmail',openSettings,'item'),el('small','',auth?auth.email:'Sample mailbox'));
  if (!auth || !fresh(auth)) foot.append(btn('Settings',openSettings,'item',keys.settings));
  nav.append(foot);
  $('#mobile-title').textContent=activeTitle();document.title=activeTitle()+' · MagicMail';
}
function drawRows() {
  const fragment=document.createDocumentFragment();
  if (box==='SEARCH') {fragment.append(el('div','status',query),btn(saved.includes(query)?'Unsave search':'Save search',async()=>{saved=saved.includes(query)?saved.filter(x=>x!==query):[...saved,query];await save(auth,[['saved',saved]]);drawNav();drawRows();},'more text-button'));}
  if (box==='LOCAL' && auth) fragment.append(btn('Open Gmail drafts',()=>openBox('DRAFT'),'more text-button'));
  if (loadError) fragment.append(el('p','status',loadError),btn('Retry',()=>openBox(box,query),'more text-button'));
  for (const row of items) {
    const b=btn('',()=>select(row,true),'row'+(row.id===selected?' is-selected':'')+(row.labels.includes('UNREAD')?' is-unread':''));
    b.dataset.id=row.id;if(row.id===selected)b.setAttribute('aria-current','true');
    const face=el('span','row-face'), one=el('span','l1'),two=el('span','l2');
    one.append(el('span','who',row.sender));
    if(row.labels.includes('STARRED'))one.append(el('span','star','★'));
    one.append(el('time','',row.when||time(row.date)));
    const what=el('span','what');what.append(el('span','subj',row.subject),document.createTextNode(row.snippet));
    two.append(what);if(row.labels.includes('UNREAD'))two.append(el('i','dot'));
    face.append(one,two);b.append(face);fragment.append(b);
  }
  if (!items.length && !loadError) fragment.append(el('div','status',fetching?'Loading…':box==='INBOX'?'All caught up.':'No conversations here.'));
  if (next) fragment.append(btn('Load more',more,'more text-button'));
  rows.replaceChildren(fragment);
}
async function more() {
  if (!auth || !next || fetching) return;
  const epoch=pageEpoch;fetching=true;
  try {const page=await listPage(auth,box,query,next);if(epoch!==pageEpoch)return;
    const ids=new Set(items.map(r=>r.id));items.push(...page.rows.filter(r=>!ids.has(r.id)));next=page.next;drawRows();
  } finally {if(epoch===pageEpoch)fetching=false;}
}
const draftRow=d=>({id:d.id,sender:'To '+(d.to||'…'),subject:d.subject||'(No subject)',snippet:d.text,date:d.updated,labels:[]});
function demoBox(id) {
  if(id==='SEARCH')return localHits(demo,query);
  if(id==='ALL')return demo.filter(r=>!r.labels.includes('TRASH'));
  if(id==='ARCHIVE')return demo.filter(r=>!r.labels.some(l=>['INBOX','SENT','TRASH'].includes(l)));
  return demo.filter(r=>r.labels.includes(id)&&(id==='TRASH'||!r.labels.includes('TRASH')));
}
async function openBox(id,q='',stay=false) {
  if (busy) return;
  if(draft) await flushDraft();
  const previous=selected, oldBox=box; draft=null;box=id;query=q;selected=null;detail=null;readEpoch++;
  const epoch=++pageEpoch;next='';items=[];loadError='';fetching=true;
  if(!stay)pane('list');drawNav();drawRows();renderReader();
  try {
    if(id==='LOCAL') items=localDrafts.map(draftRow).sort((a,b)=>b.date-a.date);
    else if(id==='LATER') {const found=auth?await values('row:'):demo;if(epoch!==pageEpoch)return;items=found.filter(r=>later.includes(r.id));}
    else if(!auth)items=demoBox(id);
    else {
      const cache=await read('page:'+id+':'+q);if(epoch!==pageEpoch)return;
      if(cache){items=cache.rows;next=cache.next;drawRows();}
      if (navigator.onLine && fresh(auth)) {
        const page=await listPage(auth,id,q);if(epoch!==pageEpoch)return;items=page.rows;next=page.next;
      } else if(id==='SEARCH') {const found=await values('row:');if(epoch!==pageEpoch)return;items=localHits(found,q);next='';}
      else if(!cache)loadError='This mailbox has not been cached on this device.';
    }
  } catch(e) {if(epoch===pageEpoch)loadError=message(e);}
  if(epoch!==pageEpoch)return;fetching=false;drawRows();
  if(items.length && !mobile.matches && id!=='LOCAL')await select(items.find(r=>oldBox===box && r.id===previous)||items[0],false);
  else renderReader();
}
async function select(row,interactive) {
  if(busy)return;
  if(draft)await flushDraft();
  const epoch=++readEpoch; draft=null;selected=row.id;detail=null;drawRows();
  if(interactive)pane('read');
  if(box==='LOCAL'){draft=structuredClone(localDrafts.find(d=>d.id===selected));renderComposer();return;}
  renderReader();
  try {
    let thread=auth?await read('detail:'+row.id):row;
    if(epoch!==readEpoch)return;
    if(thread){detail=thread;renderReader();}
    if(auth && fresh(auth) && navigator.onLine && (!thread || !row.historyId || thread.historyId!==row.historyId || interactive)) {
      thread=await getThread(auth,row.id);if(epoch!==readEpoch)return;detail=thread;renderReader();
    }
    if(!detail){sheet.querySelector('h1').textContent='Open this thread online to cache it.';return;}
    if(interactive && row.labels.includes('UNREAD') && (!auth || fresh(auth) && navigator.onLine))await mutate('read',false);
  } catch(e){if(epoch===readEpoch){notify(message(e));if(!detail)sheet.querySelector('h1').textContent='Could not load this thread.';}}
}
function bodyText(text) {
  const container=el('div','body');
  for(const para of text.split(/\n\s*\n/)){
    const p=el('p');for(const s of para.split(/(https?:\/\/[^\s<>"]+)/ig)){
      if(/^https?:\/\//i.test(s)){
        let url=s.replace(/[.,;!]+$/,'');
        while(url.endsWith(')') && url.split(')').length>url.split('(').length)url=url.slice(0,-1);
        const a=el('a','',url);a.href=url;a.rel='noopener noreferrer';a.target='_blank';p.append(a,document.createTextNode(s.slice(url.length)));
      }
      else p.append(document.createTextNode(s));
    }container.append(p);
  }return container;
}
async function download(file) {
  const data=file.data || (await api(auth,'messages/'+file.message+'/attachments/'+file.id)).data;
  const url=URL.createObjectURL(new Blob([bytes(data)],{type:'application/octet-stream'}));
  const a=el('a');a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function renderReader() {
  if(draft){renderComposer();return;}
  const article=el('article','msg');sheet.replaceChildren(article);
  if(!detail){article.append(el('h1','is-quiet',selected?'Loading conversation…':items.length?'Select a conversation.':fetching?'Loading…':'No conversation selected.'));return;}
  article.append(el('h1','',detail.subject));
  for(const part of detail.messages) {
    const section=el('section','part'), meta=el('header','meta');
    if(part.avatar && !auth){const img=el('img');img.src=part.avatar;img.alt='';meta.append(img);}
    else {meta.append(el('span','avatar',part.sender.slice(0,1).toUpperCase()));}
    const sender=el('span','from',part.sender);sender.title=part.address;
    meta.append(sender,el('span','to','to '+(part.to===auth?.email?'me':part.to)),el('time','',part.when||time(part.date,true)));
    section.append(meta,bodyText(part.text));const attachments=el('div','attachments');
    for(const file of part.attachments)attachments.append(btn(file.name,()=>download(file),'attach'));
    section.append(attachments);article.append(section);
  }
  const actions=el('div','actions');
  for(const [action,label] of [['reply','Reply'],['forward','Forward'],['star',detail.labels.includes('STARRED')?'Starred':'Star'],['later',later.includes(detail.id)?'Saved for later':'Later'],[detail.labels.includes('INBOX')?'archive':'inbox',detail.labels.includes('INBOX')?'Archive':'Inbox']])
    actions.append(btn(label,()=>run(action),'act',keys[action]));
  actions.append(btn('More…',threadMenu,'act'));article.append(actions);
}
function showDialog(title) {
  if(dialog.open)dialog.close();
  const header=el('header'),h=el('h2','',title);h.id='dialog-title';header.append(h,btn('Close',()=>dialog.close()));
  dialog.replaceChildren(header);dialog.showModal();
}
function threadMenu() {
  if(!detail)return;showDialog('Conversation');
  for(const [id,name] of [['replyAll','Reply all'],['unread',detail.labels.includes('UNREAD')?'Mark read':'Mark unread'],['trash',detail.labels.includes('TRASH')?'Restore from Trash':'Move to Trash']])
    dialog.append(btn(name,()=>{dialog.close();return run(id);},'choice',keys[id]));
  if(box==='DRAFT' && auth)dialog.append(btn('Edit Gmail draft',editRemoteDraft,'choice'));
  for(const l of userLabels)dialog.append(btn((detail.labels.includes(l.id)?'Remove ':'Apply ')+l.name,()=>{dialog.close();return mutate('label',true,l.id);},'choice'));
}

async function mutate(action,refresh=true,label='') {
  if(!detail || busy)return;
  const row=detail, owner=auth, original=[...row.labels],epoch=readEpoch;
  let add=[],remove=[],endpoint='modify';
  if(action==='later'){
    later=later.includes(row.id)?later.filter(id=>id!==row.id):[...later,row.id];
    await save(auth,[['later',later]]);if(box==='LATER')await openBox(box);else renderReader();return;
  }
  if(action==='read')remove=['UNREAD'];
  if(action==='unread') {if(original.includes('UNREAD'))remove=['UNREAD'];else add=['UNREAD'];}
  if(action==='star'){if(original.includes('STARRED'))remove=['STARRED'];else add=['STARRED'];}
  if(action==='label'){if(original.includes(label))remove=[label];else add=[label];}
  if(action==='archive')remove=['INBOX'];
  if(action==='inbox'){add=['INBOX'];remove=['SPAM'];if(original.includes('TRASH'))endpoint='untrash';}
  if(action==='trash'){endpoint=original.includes('TRASH')?'untrash':'trash';if(endpoint==='trash'){add=['TRASH'];remove=['INBOX'];}else remove=['TRASH'];}
  busy=true;
  try {
    if(owner) {
      const path='threads/'+row.id+'/';
      if(endpoint!=='modify')await api(owner,path+endpoint,{method:'POST'});
      if(endpoint==='modify' || action==='inbox')await api(owner,path+'modify',{method:'POST',body:{addLabelIds:add,removeLabelIds:remove}});
    }
    if(endpoint==='untrash')remove.push('TRASH');
    const updated=[...new Set([...original.filter(id=>!remove.includes(id)),...add])];row.labels=updated;
    const listRow=items.find(r=>r.id===row.id);if(listRow)listRow.labels=updated;
    if(owner){
      const {messages,...summary}=row;
      await save(owner,[['detail:'+row.id,row],['row:'+row.id,summary]],['sync','page:INBOX:','page:'+box+':'+query]);
    }else{demo.find(r=>r.id===row.id).labels=updated;await save(null,[['demo',demo]]);}
  } finally {busy=false;}
  if(epoch!==readEpoch)return;
  if(refresh && ['archive','inbox','trash'].includes(action)){
    pane('list');await openBox(box,query,true);notify(action==='archive'?'Archived.':action==='trash'?'Trash updated.':'Moved to Inbox.');
  } else {drawNav();drawRows();renderReader();}
}
async function compose(kind) {
  if(busy)return;
  if(draft)await flushDraft();
  const initial=draftFor(kind,detail,auth?.email||'me@example.org');
  ++readEpoch;draft=initial;pane('read');renderComposer();
  sheet.querySelector(kind==='compose'||kind==='forward'?'[name=to]':'textarea')?.focus();
}
function persistDraft(value=draft) {
  if(!value)return saveChain;
  const copy=structuredClone(value),owner=auth;
  if(!copy.to&&!copy.cc&&!copy.bcc&&!copy.subject&&!copy.text&&!copy.files.length && !copy.remoteId && !localDrafts.some(d=>d.id===copy.id))return saveChain;
  copy.updated=Date.now();localDrafts=[copy,...localDrafts.filter(d=>d.id!==copy.id)];
  saveChain=saveChain.catch(()=>{}).then(()=>save(owner,[['draft:'+copy.id,copy]]));
  return saveChain;
}
function flushDraft(){return persistDraft();}
function renderComposer() {
  const d=draft;if(!d)return;
  const article=el('article','msg'),form=el('form','composer');form.dataset.kind='new';
  article.append(el('h1','',d.threadId?'Reply':'New message'),form);
  const field=(name,label)=>{const wrap=el('label','field'),input=el('input');input.name=name;input.value=d[name]||'';input.autocomplete='off';
    input.addEventListener('input',()=>{d[name]=input.value;attempt(()=>persistDraft(d));});wrap.append(el('span','',label),input);form.append(wrap);};
  field('to','To');field('cc','Cc');field('bcc','Bcc');field('subject','Subject');
  const body=el('textarea');body.name='text';body.placeholder='Write your message';body.setAttribute('aria-label','Message');body.value=d.text;
  body.addEventListener('input',()=>{d.text=body.value;attempt(()=>persistDraft(d));});
  form.append(body);
  const attachmentList=el('div','attachments');
  for(const [i,file] of d.files.entries())attachmentList.append(btn(file.name+' ×',async()=>{d.files.splice(i,1);await persistDraft();renderComposer();},'attach'));
  const fileInput=el('input');fileInput.type='file';fileInput.multiple=true;fileInput.hidden=true;
  fileInput.addEventListener('change',()=>attempt(async()=>{
    const files=[...fileInput.files];
    const total=d.files.reduce((n,f)=>n+f.data.length*.75,0)+files.reduce((n,f)=>n+f.size,0);
    if(total>18*1024*1024)throw new Error('Choose attachments totaling 18 MiB or less.');
    for(const file of files)d.files.push({name:file.name,data:base64(new Uint8Array(await file.arrayBuffer()))});
    if(draft?.id!==d.id)return;
    await persistDraft(d);renderComposer();
  }));
  form.append(attachmentList,fileInput);
  const actions=el('div','actions'),sendButton=btn(busy?'Sending…':'Send',sendDraft,'act is-primary','Mod+Enter');
  sendButton.disabled=busy || !!d.uncertain;
  actions.append(sendButton,btn('Attach',()=>fileInput.click(),'act'),btn('Save & close',closeDraft,'act'),btn('Discard',discardDraft,'act'));
  form.append(actions);
  if(d.uncertain)form.append(el('p','draft-note','Delivery is unconfirmed. Check Sent before choosing to send again.'),btn('I checked Sent. Enable sending.',async()=>{d.uncertain=false;await persistDraft(d);renderComposer();},'text-button'));
  else form.append(el('p','draft-note',auth?'Draft saved on this device as you type.':'Sample mailbox · messages stay on this device.'));
  form.addEventListener('submit',e=>{e.preventDefault();attempt(sendDraft);});
  if(busy)for(const input of form.elements)input.disabled=true;
  sheet.replaceChildren(article);
}
async function closeDraft() {
  if(busy)return;
  await flushDraft();draft=null;await openBox('LOCAL');pane('list');
}
async function removeDraft(id) {
  await saveChain;await save(auth,[],['draft:'+id]);localDrafts=localDrafts.filter(d=>d.id!==id);
}
function discardDraft() {
  if(busy)return;showDialog('Discard this draft?');dialog.append(btn('Keep editing',()=>dialog.close()),btn('Discard draft',async()=>{
    if(draft.remoteId)await api(auth,'drafts/'+draft.remoteId,{method:'DELETE'});
    await removeDraft(draft.id);draft=null;dialog.close();await openBox('LOCAL');
  }));
}
async function sendDraft() {
  if(!draft || busy || draft.uncertain)return;
  const d=draft, owner=auth, payload=outgoing(d,owner?.email||'me@example.org');
  if(owner && (!fresh(owner)||!navigator.onLine))throw new Error('Go online and reconnect Gmail before sending. Your draft is saved.');
  busy=true;let sent=false,attempted=false;
  try {
    d.uncertain=true;await persistDraft(d);renderComposer();
    if(owner){attempted=true;await api(owner,d.remoteId?'drafts/send':'messages/send',{method:'POST',body:d.remoteId?{id:d.remoteId,message:payload}:payload});}
    else {
      demo.unshift({id:d.id,sender:'You',subject:d.subject,snippet:d.text.slice(0,160),labels:['SENT'],date:Date.now(),messages:[{sender:'You',address:'me@example.org',to:d.to,date:Date.now(),text:d.text,attachments:d.files}]});
      await save(null,[['demo',demo]]);
    }
    sent=true;await removeDraft(d.id);draft=null;
  } catch(e) {
    if(!sent && (!attempted || (e.status && e.status<500)))d.uncertain=false;
    await persistDraft(d);throw e;
  } finally {busy=false;if(draft)renderComposer();}
  await openBox('SENT');notify(owner?'Message sent.':'Message added to sample Sent.');
}
async function editRemoteDraft() {
  // Gmail's draft ID is separate from the message and thread IDs.
  const selectedThread=detail;
  let page='',remote;
  do {
    const data=await api(auth,'drafts',{query:{maxResults:100,...(page?{pageToken:page}:{})}});
    remote=data.drafts?.find(d=>d.message.threadId===selectedThread.id);
    page=data.nextPageToken;
  } while(!remote && page);
  if(!remote)throw new Error('This draft has already changed in Gmail.');
  const part=selectedThread.messages.find(m=>m.id===remote.message.id);
  if(!part)throw new Error('Reopen the thread to refresh this draft.');
  const raw=await api(auth,'drafts/'+remote.id,{query:{format:'metadata'}});
  const h=n=>raw.message.payload?.headers?.find(h=>h.name.toLowerCase()===n)?.value||'';
  const existing=localDrafts.find(d=>d.remoteId===remote.id);
  const value=existing||{...draftFor('compose',null,''),remoteId:remote.id,threadId:selectedThread.id,to:part.to,cc:part.cc,bcc:h('bcc'),subject:part.subject,text:part.text,mid:h('in-reply-to'),refs:h('references')};
  if(!existing)for(const file of part.attachments)value.files.push({name:file.name,data:file.data||(await api(auth,'messages/'+part.id+'/attachments/'+file.id)).data});
  draft=structuredClone(value);dialog.close();pane('read');renderComposer();await persistDraft();
}
function openSearch() {
  showDialog('Search mail');const input=el('input');input.placeholder='Search messages, people, or Gmail operators';input.setAttribute('aria-label','Search mail');input.autocomplete='off';
  const chips=el('div','chips'),results=el('div');let cached=[],version=0;
  const search=async()=>{const q=input.value.trim();if(!q)return;dialog.close();await openBox('SEARCH',q);};
  for(const [name,operator] of [['Unread','is:unread'],['Starred','is:starred'],['Attachments','has:attachment'],['From','from:'],['Last week','newer_than:7d']]){
    chips.append(btn(name,()=>{input.value=(input.value.trim()+' '+operator).trim();input.focus();render();}));
  }
  function render(){
    const q=input.value.trim();results.replaceChildren();
    if(q)results.append(btn((auth && fresh(auth) && navigator.onLine?'Search all Gmail for “':'Search cached mail for “')+q+'”',search,'choice','Enter'));
    for(const row of (q?localHits(cached,q):cached).slice(0,7)){
      const choice=btn(row.sender,async()=>{dialog.close();await select(row,true);},'choice');choice.append(el('span','',row.subject));results.append(choice);
    }
  }
  input.addEventListener('input',render);
  dialog.addEventListener('keydown',function navigate(e){
    if(!dialog.contains(input)){dialog.removeEventListener('keydown',navigate);return;}
    const choices=[...results.querySelectorAll('button')],idx=choices.indexOf(document.activeElement);
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();choices[Math.max(0,Math.min(choices.length-1,idx+(e.key==='ArrowDown'?1:-1)))]?.focus();}
    if(e.key==='Enter' && e.target===input){e.preventDefault();attempt(search);}
  });
  dialog.append(input,chips,results);input.focus();cached=auth?items:demo;render();
  if(auth){const id=++version;values('row:').then(rows=>{if(id===version && dialog.contains(input)){cached=rows;render();}}).catch(e=>notify(message(e)));}
}

async function enableBackground() {
  if(!registration?.periodicSync){bgStatus='This browser refreshes when you open or return to Mail.';return;}
  try {
    await registration.periodicSync.register('mail-inbox',{minInterval:15*60*1000});
    bgStatus='Scheduled by the browser while Gmail access is valid.';
  } catch {bgStatus='The browser has not granted periodic sync. Install the app and use it regularly.';}
}
async function refresh(force=false) {
  if(syncTask)return syncTask;
  if(!auth||!fresh(auth)||!navigator.onLine||document.hidden||busy||(!force && Date.now()-lastSync<60000))return;
  const owner=auth, prior=await read('sync'), started=pageEpoch;
  if(syncTask)return syncTask;
  syncTask=(async()=>{
    await syncInbox(owner);const synced=await read('sync');
    lastSync=synced?.at||Date.now();
    if(box==='INBOX' && started===pageEpoch && !draft && !busy && !fetching && auth?.id===owner.id && (force || prior?.cursor!==synced?.cursor)){
      const page=await read('page:INBOX:');
      if(page && started===pageEpoch){items=page.rows;next=page.next;drawRows();
        const active=items.find(r=>r.id===selected);
        if(active && detail?.historyId!==active.historyId)await select(active,false);
        else if(!active && (!mobile.matches || document.body.dataset.pane==='read')){
          if(items.length)await select(items[0],false);else{++readEpoch;selected=null;detail=null;renderReader();}
        }
      }
    }
  })().finally(()=>{syncTask=null;});return syncTask;
}
async function disconnect() {
  showDialog('Disconnect this device?');dialog.append(el('p','','This clears cached conversations, saved searches, Later, and drafts on this device. Mail already sent or stored in Gmail stays in your account.'));
  dialog.append(btn('Cancel',()=>dialog.close()),btn('Disconnect and clear',async()=>{
    const token=auth?.token;await saveChain.catch(()=>{});await activate(null);
    try{await registration?.periodicSync?.unregister('mail-inbox');}catch{}
    if(token && globalThis.google?.accounts?.oauth2)google.accounts.oauth2.revoke(token,()=>{});
    channel.postMessage('session');location.reload();
  }));
}
async function connect() {
  if(!clientId())throw new Error('The publisher must configure Google sign-in first.');
  if(!loginReady)throw new Error('Google sign-in is loading. Try again in a moment.');
  const newAuth=await authorize(auth?.email);
  if(auth && auth.email!==newAuth.email)throw new Error('Disconnect this device first, then connect the other account.');
  await activate(newAuth);channel.postMessage('session');location.reload();
}
function openSettings() {
  showDialog('Settings');keyCapture=null;
  const account=el('div');account.append(el('h3','','Gmail'),el('p','',auth?auth.email:'Connect your Google account to read, search, and send mail.'));
  const id=clientId();
  if(id){
    const connectButton=btn(auth?'Renew Gmail access':'Connect with Google',connect);account.append(connectButton);
    connectButton.disabled=!loginReady;
    prepareLogin().then(()=>{loginReady=true;connectButton.disabled=false;}).catch(e=>{connectButton.textContent=message(e);});
  } else {
    account.append(el('p','','Google sign-in is waiting for the publisher’s OAuth client ID.'));
    const details=el('details');details.append(el('summary','','Publisher setup'));
    const input=el('input');input.placeholder='Web client ID';input.setAttribute('aria-label','Google OAuth web client ID');
    details.append(input,btn('Save client ID',()=>{
      const value=input.value.trim();if(!/^\d+-[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(value))throw new Error('Enter a Google Web OAuth client ID.');
      localStorage.setItem('magicmail.client',value);openSettings();
    }));account.append(details);
  }
  if(auth)account.append(btn('Disconnect this device',disconnect));
  dialog.append(account,el('h3','','Sync'));
  const syncText=el('p','',auth?(fresh(auth)?'Gmail access active. ':'Reconnect to refresh. ')+(lastSync?'Last inbox sync '+time(lastSync,true)+'.':'Inbox has not synced yet.'):'Connect Gmail to enable sync.');
  dialog.append(syncText);
  if(auth)dialog.append(btn('Sync now',async()=>{if(!fresh(auth))throw new Error('Reconnect Gmail to refresh.');if(!navigator.onLine)throw new Error('Device offline.');await refresh(true);openSettings();}));
  if(auth && registration?.periodicSync)dialog.append(btn('Enable background refresh',async()=>{await enableBackground();openSettings();}));
  dialog.append(el('p','',bgStatus || (registration?.periodicSync?'Periodic refresh is available for eligible installed apps.':'This browser refreshes on open and resume.')));
  dialog.append(el('h3','','Keyboard shortcuts'),el('p','','Select a binding and press a new key. Escape cancels.'));
  for(const [name,key] of Object.entries(keys)){
    const wrap=el('div','binding');const capture=btn(keyLabel(key),()=>{keyCapture={name,button:capture};capture.textContent='Press key…';});wrap.append(el('span','',titles[name]),capture);dialog.append(wrap);
  }
  dialog.append(btn('Restore default bindings',()=>{keys={...bindings};localStorage.removeItem('magicmail.keys');openSettings();}));
  const links=el('p');for(const [path,title] of [['./about.html','About MagicMail'],['./privacy.html','Privacy']]){const a=el('a','',title);a.href=path;links.append(a,document.createTextNode('  '));}dialog.append(links);
}
async function run(action) {
  if(busy)return;
  if(action==='search')return openSearch();
  if(action==='settings')return openSettings();
  if(action==='compose')return compose(action);
  if(action==='next'||action==='previous'){
    const at=items.findIndex(r=>r.id===selected),step=action==='next'?1:-1,row=items[Math.max(0,Math.min(items.length-1,at+step))];
    if(row){await select(row,true);[...rows.querySelectorAll('.row')].find(n=>n.dataset.id===row.id)?.scrollIntoView({block:'nearest'});}return;
  }
  if(!detail || draft)return;
  if(['reply','replyAll','forward'].includes(action))return compose(action);
  return mutate(action);
}
document.addEventListener('keydown',e=>{
  if(e.isComposing || e.defaultPrevented || e.repeat)return;
  const key=chord(e);
  if(dialog.open){
    if(keyCapture){e.preventDefault();const name=keyCapture.name;
      if(e.key==='Escape'){keyCapture=null;openSettings();return;}
      if(!key || ['Control','Shift','Meta','Alt','Tab','Enter'].includes(e.key))return;
      if(Object.entries(keys).some(([id,k])=>id!==name&&k===key)){notify('That shortcut is already assigned.');return;}
      keys[name]=key;localStorage.setItem('magicmail.keys',JSON.stringify(keys));keyCapture=null;openSettings();
    }return;
  }
  if(draft && key==='Mod+Enter'){e.preventDefault();attempt(sendDraft);return;}
  if(e.key==='Escape'){if(draft || document.body.dataset.pane!=='list'){e.preventDefault();attempt(back);}return;}
  if(e.target.closest('input,textarea,select,[contenteditable=true]') || draft)return;
  const name=Object.keys(keys).find(name=>keys[name]===key) || ({ArrowDown:'next',ArrowUp:'previous'})[key];
  if(name){e.preventDefault();attempt(()=>run(name));}
});
dialog.addEventListener('close',()=>{keyCapture=null;});
$('#menu').addEventListener('click',()=>{if(document.body.dataset.pane==='read')attempt(back);else if(document.body.dataset.pane==='nav')attempt(back);else pane('nav');});
document.querySelectorAll('[data-action]').forEach(b=>b.addEventListener('click',()=>attempt(()=>run(b.dataset.action))));
async function init() {
  auth=await session();
  if(!auth){demo=(await read('demo')) || (await import('./demo.js')).demo;}
  try{const custom=JSON.parse(localStorage.getItem('magicmail.keys')||'{}');for(const k of Object.keys(keys))if(typeof custom[k]==='string')keys[k]=custom[k];}catch{}
  [saved,later,localDrafts]=await Promise.all([read('saved').then(x=>x||[]),read('later').then(x=>x||[]),values('draft:')]);
  userLabels=auth?(await read('labels'))||[]:['Work','Personal','Finance'].map(id=>({id,name:id}));
  lastSync=(await read('sync'))?.at || 0;
  history.replaceState(null,'',location.pathname+location.search);pane('list',false);
  if('serviceWorker' in navigator){
    navigator.serviceWorker.register('./sw.js',{type:'module',scope:'./'}).then(async r=>{
      registration=r;
      if(r.periodicSync && (await r.periodicSync.getTags()).includes('mail-inbox'))bgStatus='Scheduled by the browser while Gmail access is valid.';
    }).catch(e=>{bgStatus='Offline install unavailable: '+message(e);});
    navigator.serviceWorker.addEventListener('message',e=>{if(e.data==='inbox-refreshed')attempt(()=>refresh(true));});
  }
  await openBox('INBOX');
  if(auth && fresh(auth) && navigator.onLine){
    attempt(async()=>{userLabels=(await api(auth,'labels')).labels.filter(l=>l.type==='user');await save(auth,[['labels',userLabels]]);drawNav();});
    attempt(()=>refresh());
  }
  setInterval(()=>attempt(()=>refresh()),60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){drawNav();attempt(()=>refresh());}});
  window.addEventListener('online',()=>attempt(()=>refresh(true)));
}
init().catch(e=>{notify(message(e));sheet.replaceChildren(el('p','status','Mail could not open local storage. Check browser storage permissions, then reload.'));});

