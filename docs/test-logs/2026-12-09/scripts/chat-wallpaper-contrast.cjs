// Screenshots room 1179 with every pattern wallpaper (then restores its own). Usage: node chat-wallpaper-contrast.cjs <prefix>
// Also run in the browser: every CHAT_WALLPAPERS css must parse (style.background not empty).
const {chromium,devices}=require('playwright');const OUT=process.argv[2];
const IDS=['doodle','maze-green','maze-grey','maze-orange','maze-night','organic-beige','organic-grey','organic-mint','organic-lavender','khatam','girih','hexagram','petals'];
(async()=>{const B='http://localhost:3200';
const r=await (await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'admin@credence.test',password:'ProbePass123'})})).json();
const H={'content-type':'application/json',Authorization:'Bearer '+r.token};
const rooms=await (await fetch(B+'/api/chat/rooms',{headers:H})).json();const list=rooms.rooms||rooms;const orig=(list.find(x=>x.id==1179)||{}).wallpaper||'soft';
const b=await chromium.launch();const c=await b.newContext({...devices['Pixel 7'],deviceScaleFactor:1});const p=await c.newPage();
await p.goto(B+'/');await p.evaluate(([t,u])=>{localStorage.setItem('mpr_token',t);localStorage.setItem('mpr_user',JSON.stringify(u));},[r.token,r.user]);
for(const id of IDS){await fetch(B+'/api/chat/rooms/1179/wallpaper',{method:'PUT',headers:H,body:JSON.stringify({wallpaper:id,forAll:false})});
 await p.goto(B+'/chat?bubble=1&room=1179');await p.waitForTimeout(3500);
 await p.locator('.chat-thread').screenshot({path:`${OUT}-${id}.png`});}
await fetch(B+'/api/chat/rooms/1179/wallpaper',{method:'PUT',headers:H,body:JSON.stringify({wallpaper:orig,forAll:false})});
console.log('restored',orig);await b.close();})();
