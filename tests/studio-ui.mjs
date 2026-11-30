// Real desktop/lite clients, HQStudio/HQTalk and admitted node transport; fake Mac project runner.
// No real gh, git clone, Claude process or organization repository is used.
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';
const { studioFixture } = await tsImport('./support/studio.ts', import.meta.url);
const { studioHandlers } = await tsImport('../src/server/hq/studio-handlers.ts', import.meta.url);
const { talkHandlers } = await tsImport('../src/server/hq/talk-handlers.ts', import.meta.url);
const { talkView } = await tsImport('../src/server/hq/talk-views.ts', import.meta.url);
const { hqView } = await tsImport('../src/server/hq/views.ts', import.meta.url);
const cleanups=[], f=studioFixture({after:fn=>cleanups.push(fn)}), root=realpathSync(process.cwd()), out=path.join(root,'.paradev/shots-studio');mkdirSync(out,{recursive:true});
const server=await createServer({configFile:root+'/vite.config.ts',root:root+'/src/client',configLoader:'runner',cacheDir:out+'/.vite',logLevel:'warn',server:{host:'127.0.0.1',port:0,fs:{allow:[root,realpathSync(root+'/node_modules')]}}});await server.listen();
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN??'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const errors=[], sent=[], linkFrames=[], sockets=new Map(), clients=new Map(), projects=new Map();
const arrivals=[];
const board={ideas:[{id:'inbox',title:'One project inbox',note:'Keep decisions and next steps together.',feedback:[]}],decisions:['Private until Jonathan opens the floor'],plan:['Review the first screen','Build the approved version'],screens:[{id:'home-v1',title:'Project home',version:1,status:'sketch',note:'A first direction with a long overview.',feedback:[]},{id:'home-v2',title:'Project home',version:2,status:'review',note:'A shorter overview with the next action first.',feedback:[]}],brand:{name:'Studio Test',tagline:'A calm place to build',colors:['#6748c7','#f4e7d3']}};
const push=(page,m)=>sockets.get(page)?.send(JSON.stringify(m));
f.ctx.sendTo=(c,m)=>{for(const [page,client] of clients)if(client===c)push(page,m);};
f.ctx.warn=(c,text)=>f.ctx.sendTo(c,{t:'toast',text,level:'warn'});
f.ctx.broadcast=m=>{for(const [page] of clients)push(page,m);};
f.ctx.toFloor=(floor,m)=>{for(const [page,c] of clients)if(c.peer.floor===floor.id){if(m.t==='gong')arrivals.push({client:c.id,floor:floor.id,event:'gong'});push(page,m);}};
f.building.add=async(repo,by)=>{const id='repo-'+repo.split('/')[1].toLowerCase(),dir=path.join(f.dir,id);mkdirSync(dir,{recursive:true});return f.building.addLocal({id,repo,dir,name:repo.split('/')[1],addedBy:by,addedAt:Date.now()});};
const snapshot=()=>{f.ws.frame({t:'hq.snapshot',computerId:'mac',observedAt:Date.now(),projects:[...projects.values()]});publish();};
function publish(){for(const [page,c] of clients){push(page,{t:'floors',floors:f.ctx.floorInfos(c)});push(page,{t:'drafts',state:f.studio.state(c.peer.floor,c.accountId,{enabled:true,canStart:false})});push(page,{t:'hq.leads',view:talkView(f.ctx,c)});push(page,{t:'hq',view:hqView(f.ctx,f.ctx.floorOf(c),c)});}}
const original=f.ws.send.bind(f.ws);
f.ws.send=raw=>{original(raw);const m=JSON.parse(raw);linkFrames.push(m);
 if(m.t==='project.new')setTimeout(()=>{projects.set(m.name,{project:{name:m.name,localState:'draft',hasMainLead:true,departmentLeads:[]},agents:[],draft:structuredClone(board)});snapshot();f.ws.frame({t:'project.result',id:m.id,ok:true,detail:'Your private Studio is ready',project:m.name,greeting:'Hi Jonathan, I am your Studio lead. What are we building?'});},20);
 if(m.t==='project.open')setTimeout(()=>{const p=projects.get(m.project);p.project.localState='present';p.project.repo='PhaseOneVenturesAI/'+m.project.toLowerCase().replaceAll(' ','-');f.ws.frame({t:'project.result',id:m.id,ok:true,detail:'Floor opened',project:m.project,repo:p.project.repo});setTimeout(snapshot,50);},20);
 if(m.t==='project.add')setTimeout(()=>{const name=m.repo.split('/')[1];projects.set(name,{project:{name,repo:m.repo,localState:'present',hasMainLead:true,departmentLeads:[]},agents:[]});f.ws.frame({t:'project.result',id:m.id,ok:true,detail:'Project added',project:name,repo:m.repo});snapshot();},20);
 if(m.t==='lead.send')setTimeout(()=>{f.ws.frame({t:'lead.reply',id:m.id,text:'Hello Jonathan. I have updated the board.'});const row=projects.get(m.target.project);if(m.text.startsWith('Feedback'))row.draft.decisions.push(m.text);snapshot();},30);
};f.admit();
async function enter(page,c,id){c.peer.floor=id;await page.evaluate(id=>{const o=window.__office??window.__lite,s=o.store;s.floor=id;s.project={name:s.floors.find(f=>f.id===id)?.name??id,dir:'/fixture',agentProviders:['claude'],defaultProvider:'claude'};s.emit('project');s.emit('floor');if(window.__audit){window.__audit.core.trip=null;window.__audit.core.upTop=false;o.player.enabled=true;}},id);publish();}
f.ctx.goToFloor=(c,floor)=>{for(const [page,client]of clients)if(client===c){arrivals.push({client:c.id,floor:floor.id,event:'enter'});void enter(page,c,floor.id);}};
async function setup(lite=false,role='owner'){
 const page=await browser.newPage({reducedMotion:lite?'reduce':'no-preference',viewport:lite?{width:390,height:844}:{width:1280,height:800}});page.on('pageerror',e=>errors.push(e.message));
 const c={...f[role==='owner'?'owner':'coworker'],id:'browser-'+clients.size,peer:{name:role==='owner'?'Jonathan':'Eve',floor:role==='owner'?'hq':'public'}};clients.set(page,c);f.ctx.clients.set(c.id,c);
 await page.addInitScript(()=>{localStorage.setItem('agent-office.profile',JSON.stringify({name:'Jonathan',color:'#5b3cc4',look:{skin:0,hair:0,style:0}}));localStorage.setItem('agent-office.settings',JSON.stringify({muted:true,musicMuted:true,volume:0,music:0,view:'first'}));if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{throw Error('fixture');};});
 await page.route('**/api/**',r=>r.fulfill({contentType:'application/json',body:'{}'}));
 await page.route('**/api/whoami',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({me:{admin:false,account:{name:c.peer.name,role:'member'}}})}));
 await page.route('**/main.ts*',async r=>{const response=await r.fetch();await r.fulfill({response,body:(await response.text())+'\nwindow.__audit={ctx,core,parts};'});});
 await page.route('**/lite.ts*',async r=>{const response=await r.fetch();await r.fulfill({response,body:(await response.text())+'\nwindow.__lite={store,net};'});});
 await page.routeWebSocket(/\/ws(?:\?|$)/,ws=>{sockets.set(page,ws);ws.onMessage(raw=>{const m=JSON.parse(String(raw));sent.push(m);if(studioHandlers[m.t])studioHandlers[m.t](f.ctx,c,m);else if(talkHandlers[m.t])talkHandlers[m.t](f.ctx,c,m);else if(m.t==='floor.go'&&f.ctx.floorVisible(m.floor,c))void enter(page,c,m.floor);});});
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/${lite?'lite':'?3d=1'}`);await page.waitForFunction(lite=>lite?window.__lite?.net.up:window.__audit&&window.__office?.net.up,lite);
 await page.evaluate(({name,lite})=>{const o=lite?window.__lite:window.__office;o.store.me={admin:false,account:{name,role:'member'}};o.store.you='self';o.store.emit('me');document.getElementById('loading')?.remove();document.getElementById('loading-screen')?.remove();if(!lite){window.__audit.parts.travel.ride=id=>o.net.send({t:'floor.go',floor:id});window.__audit.core.trip=null;window.__audit.core.upTop=false;o.player.enabled=true;o.player.view='first';o.sky.show({hour:12,weather:'clear'});}}, {name:c.peer.name,lite});
 await enter(page,c,c.peer.floor);return{page,c};
}
async function elevator(page){await page.evaluate(async()=>{const {openElevator}=await import('/ui/elevator.ts');openElevator({net:window.__office.net,ride:id=>window.__office.net.send({t:'floor.go',floor:id}),downstairs:()=>false});});}
async function close(page){await page.locator('.modal .btn.close').last().click();}
async function review(page,lite=false){if(lite){await page.locator('#btn-board').click();await page.getByRole('button',{name:'Open One project inbox',exact:true}).click();}else await page.evaluate(async()=>{const {openDraftCard}=await import('/shared/drafts/card.ts');openDraftCard({send:m=>window.__office.net.send(m)},'ideas','inbox');});await page.getByRole('button',{name:'👍',exact:true}).click();await page.waitForTimeout(150);assert.ok(linkFrames.some(m=>m.t==='lead.send'&&m.text.includes('👍')));await page.screenshot({path:path.join(out,lite?'phone-review.png':'desktop-review.png')});await close(page);if(lite)await close(page);}
try{
 const {page,c}=await setup();await elevator(page);await page.getByRole('button',{name:'✨ New project',exact:true}).click();await page.getByRole('textbox',{name:'Project name',exact:true}).fill('Studio Test');await page.getByRole('button',{name:'New project',exact:true}).click();
 await page.waitForFunction(()=>window.__office.store.drafts.here?.name==='Studio Test',{timeout:20000});await page.waitForFunction(()=>window.__office.scene.getObjectByName('drafts')?.visible);await page.waitForTimeout(500);
 await page.evaluate(()=>{const p=window.__office.player;p.pos.set(8.3,0,-10.3);p.camYaw=Math.atan2(-(9.8-8.3),-(-7.3+10.3));p.lookPitch=.12;p.updateCamera(true);});await page.screenshot({path:path.join(out,'desktop-studio.png')});
 // E at the actual Studio lead interaction uses the normal chat, with a real HQTalk relay.
 await page.evaluate(()=>{const {ctx}=window.__audit;ctx.interactions.use({kind:'draftlead'},'E');});
 await page.getByText('Hi Jonathan, I am your Studio lead. What are we building?',{exact:true}).waitFor();await page.getByRole('textbox',{name:'Message',exact:true}).fill('What are we building?');await page.getByRole('button',{name:'Send',exact:true}).click();await page.getByText('Hello Jonathan. I have updated the board.',{exact:true}).waitFor();await page.screenshot({path:path.join(out,'desktop-chat.png')});await close(page);
 await review(page);
 await page.evaluate(async()=>{const{openDraftCard}=await import('/shared/drafts/card.ts');openDraftCard({send:m=>window.__office.net.send(m)},'screens','home-v2');});await page.getByRole('button',{name:'v1 · sketch'}).waitFor();await page.getByRole('button',{name:'v2 · review'}).waitFor();await page.getByRole('button',{name:'Approve',exact:true}).click();await page.screenshot({path:path.join(out,'desktop-versions.png')});await close(page);
 const desks=()=>page.evaluate(()=>[...window.__office.office.desks.entries()].filter(([id,d])=>/^desk-(?:[1-9]|1[0-6])$/.test(id)&&d.group.visible).map(([id])=>id));
 const covered=await desks();
 f.ws.frame({t:'hq.activity',target:{project:'Studio Test'},helpers:[{id:'1'.repeat(32),title:'Designing the home screen',kind:'subagent'}]});
 publish();
 await page.waitForFunction(()=>window.__office.store.drafts.here?.designers===1);
 assert.deepEqual(covered,[], 'the Studio starts with all desk pods covered');
 assert.equal((await desks()).length,4, 'a live helper uncovers one desk pod');
 const overview=()=>page.evaluate(()=>{const p=window.__office.player;p.pos.set(12.5,0,7.5);p.camYaw=Math.atan2(16.5,12);p.lookPitch=-.12;p.updateCamera(true);});
 await page.evaluate(()=>{const p=window.__office.player;p.pos.set(2,0,-7.7);p.camYaw=Math.atan2(3.5,-3.7);p.lookPitch=-.18;p.updateCamera(true);});
 await page.screenshot({path:path.join(out,'desktop-uncovered-desk.png')});
 // K aims at the existing studio table, not a test-only button.
 await page.evaluate(()=>{const o=window.__office,p=o.player;p.pos.set(5.4,0,-2.2);p.camYaw=0;p.lookPitch=-.22;p.updateCamera(true);});await page.waitForTimeout(400);await page.waitForFunction(()=>window.__office.player.hasMouse,undefined,{timeout:5000});assert.equal(await page.evaluate(()=>window.__audit.parts.pointer.target()?.kind),'studiotable');await page.keyboard.press('k');await page.getByRole('dialog',{name:'Open floor',exact:true}).waitFor();await page.getByRole('textbox',{name:'Project name, to confirm'}).fill('wrong');assert.equal(await page.getByRole('button',{name:'Open floor',exact:true}).isDisabled(),true);await page.getByRole('textbox',{name:'Project name, to confirm'}).fill('Studio Test');await page.waitForTimeout(600);await page.screenshot({path:path.join(out,'desktop-open-confirm.png')});
 const studioId=c.peer.floor, dim=await page.evaluate(()=>window.__audit.parts.stage.hemi.intensity);
 await page.getByRole('button',{name:'Open floor',exact:true}).click();
 await page.getByRole('dialog',{name:'Open floor',exact:true}).waitFor({state:'hidden'});
 await overview();
 await page.waitForFunction(({studioId,dim})=>window.__office.store.floor===studioId&&window.__office.scene.getObjectByName('drafts')?.visible&&window.__audit.parts.stage.hemi.intensity>dim*1.5,{studioId,dim});
 await page.screenshot({path:path.join(out,'desktop-studio-kickoff.png')});
 await page.waitForFunction(()=>window.__office.store.floor==='repo-studio-test'&&window.__office.store.floors.some(f=>f.id==='repo-studio-test'&&f.isNew));
 assert.deepEqual(arrivals.filter(a=>a.client===c.id&&a.floor==='repo-studio-test').map(a=>a.event),['enter','gong']);
 await elevator(page);await page.locator('.new-tag').first().waitFor();await page.screenshot({path:path.join(out,'desktop-new-floor.png')});await close(page);
 await enter(page,c,'hq');await page.evaluate(async()=>{const{openHQBoard}=await import('/features/hq/ui.ts');const{studioActions}=await import('/shared/studio/actions.ts');openHQBoard(window.__office.store.hq,undefined,undefined,undefined,()=>studioActions(window.__office.net));});await page.getByRole('button',{name:'Add your project',exact:true}).click();await page.getByRole('textbox',{name:'Repository or folder'}).fill('PhaseOneVenturesAI/Skedaddle');await page.getByRole('button',{name:'Add your project',exact:true}).last().click();await page.waitForFunction(()=>window.__office.store.floors.some(f=>f.repo==='PhaseOneVenturesAI/Skedaddle'));
 const phone=await setup(true);await phone.page.getByRole('button',{name:'New project',exact:true}).click();await phone.page.getByRole('textbox',{name:'Project name',exact:true}).fill('Phone Studio');await phone.page.getByRole('button',{name:'New project',exact:true}).last().click();await phone.page.waitForFunction(()=>window.__lite.store.drafts.here?.name==='Phone Studio');await phone.page.screenshot({path:path.join(out,'phone-studio.png')});await review(phone.page,true);
 await phone.page.getByRole('button',{name:'Add your project',exact:true}).click();await phone.page.getByRole('textbox',{name:'Repository or folder'}).fill('PhaseOneVenturesAI/Skedaddle');await phone.page.waitForTimeout(300);await phone.page.getByRole('dialog',{name:'Add your project',exact:true}).waitFor({state:'visible'});await phone.page.screenshot({path:path.join(out,'phone-add.png')});await phone.page.getByRole('button',{name:'Add your project',exact:true}).last().click();await phone.page.waitForFunction(()=>window.__lite.store.floor==='repo-skedaddle');
 const outsider=await setup(false,'coworker');assert.equal(f.ctx.floorInfos(outsider.c).some(f=>f.draft),false);assert.equal(await outsider.page.evaluate(()=>!!window.__office.store.drafts.here),false);assert.ok(!JSON.stringify(talkView(f.ctx,outsider.c)).includes('Phone Studio'));await outsider.page.screenshot({path:path.join(out,'coworker.png')});
 assert.equal(await phone.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);writeFileSync(path.join(out,'results.json'),JSON.stringify({errors,projectFrames:linkFrames.filter(f=>f.t.startsWith('project.')),feedback:linkFrames.filter(f=>f.t==='lead.send').map(f=>f.text)},null,2));console.log('Studio desktop/phone flow passed');
}finally{await browser.close();await server.close();for(const fn of cleanups.reverse())await fn();}
