import { execSync } from 'node:child_process';
const B='http://localhost:3200';
const sql=(q)=>execSync(`mysql -h127.0.0.1 -ucred -pcredpass admin_ui -N -e "${q.replace(/"/g,'\\"')}"`).toString().trim();
let fails=0; const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m); if(!c) fails++;};
const login=async(id,pw)=>{const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:id,password:pw})});const d=await r.json();return d.token;};
const call=async(t,m,u,b)=>{const r=await fetch(B+u,{method:m,headers:{'content-type':'application/json',authorization:'Bearer '+t},body:b?JSON.stringify(b):undefined});let d;try{d=await r.json()}catch{d=null}return {s:r.status,d};};
const T=await login('admin@credence.test','ProbePass123');
// clean slate for 3 test employees
const ids=sql("SELECT GROUP_CONCAT(id) FROM all_employees WHERE employee_id IN ('SG-1101','SG-1102','SG-1103')");
sql(`DELETE FROM employee_payment_accounts WHERE employee_id IN (${ids})`);
const rows=[
 {__row:2, employee_id:'SG-1102', account_type:'Bank', bank_name:'Dutch-Bangla Bank', branch_name:'Gulshan', routing_number:'90261725', account_number:'1051100012345', account_name:'Abdul Hamid', percentage:'70'},
 {__row:3, employee_id:'sg-1102', account_type:'bKash', account_number:'1711000000', percentage:'30%'},
 {__row:4, employee_id:'SG-1103', account_type:'Cash'},
 {__row:5, employee_id:'SG-1101', account_type:'Bank', bank_name:'City', account_number:'111', percentage:60},
 {__row:6, employee_id:'SG-1101', account_type:'MFS', provider:'Nagad', account_number:'01811000000', percentage:50},
 {__row:7, employee_id:'NOPE-1', account_type:'Bank', account_number:'1', percentage:10},
];
let r=await call(T,'POST','/api/data-import/payment_accounts',{rows,dry_run:true});
ok(r.s===400,'mode required -> 400');
r=await call(T,'POST','/api/data-import/payment_accounts',{rows,dry_run:true,mode:'add'});
console.log(JSON.stringify(r.d.summary)); for(const x of r.d.results) console.log('  ',x.row,x.status,x.message);
const st=(d,n)=>d.results.find(x=>x.row===n);
ok(st(r.d,2).status==='create'&&st(r.d,3).status==='create'&&st(r.d,4).status==='create','dry: 2,3,4 create');
ok(st(r.d,5).status==='error'&&st(r.d,6).status==='error' && /110%/.test(st(r.d,5).message),'over 100% -> both rows error');
ok(st(r.d,7).status==='error','unknown employee error');
ok(sql(`SELECT COUNT(*) FROM employee_payment_accounts WHERE employee_id IN (${ids})`)==='0','dry run writes nothing');
r=await call(T,'POST','/api/data-import/payment_accounts',{rows,dry_run:false,mode:'add',file_name:'a.xlsx'});
ok(r.d.summary.create===3,'import: 3 created');
const e2=sql("SELECT id FROM all_employees WHERE employee_id='SG-1102'");
console.log(sql(`SELECT account_type,account_label,bank_name,routing_number,account_name,provider,account_number,percentage,is_active,sort_order FROM employee_payment_accounts WHERE employee_id=${e2}`));
ok(sql(`SELECT routing_number FROM employee_payment_accounts WHERE employee_id=${e2} AND account_type='bank'`)==='090261725','routing leading 0 restored');
ok(sql(`SELECT CONCAT(provider,' ',account_number) FROM employee_payment_accounts WHERE employee_id=${e2} AND account_type='mfs'`)==='bKash 01711000000','bKash provider + leading 0');
ok(sql(`SELECT percentage FROM employee_payment_accounts a JOIN all_employees e ON e.id=a.employee_id WHERE e.employee_id='SG-1103'`)==='100.00','single row empty % -> 100');
ok(Number(sql(`SELECT COUNT(*) FROM employee_change_log WHERE employee_id=${e2} AND field_name='payment_account' AND new_value LIKE '%Data Import%'`))>=2,'change log written');
ok(Number(sql(`SELECT COUNT(*) FROM alerts WHERE user_id=4 AND title='Salary account changed'`))>=1,'employee alerted');
ok(sql(`SELECT mode FROM data_import_runs ORDER BY id DESC LIMIT 1`)==='add','run logged with mode');
// same again -> skip
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:rows.slice(0,3),dry_run:false,mode:'add'});
ok(r.d.summary.skip===3,'same sheet again -> all skip');
// Add over 100 with existing
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1103',account_type:'Bank',account_number:'999',percentage:10}],dry_run:true,mode:'add'});
ok(r.d.results[0].status==='error'&&/100% already on file/.test(r.d.results[0].message),'add: existing 100% + 10 -> error');
// Replace SG-1102 with Nagad 100 + bank updated
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1102',account_type:'Nagad',account_number:'01911000000',percentage:40},{__row:3,employee_id:'SG-1102',account_type:'Bank',bank_name:'Dutch-Bangla Bank',branch_name:'Banani',routing_number:'090261725',account_number:'1051100012345',account_name:'Abdul Hamid',percentage:60}],dry_run:false,mode:'replace'});
for(const x of r.d.results) console.log('  ',x.row,x.status,x.message);
ok(st(r.d,2).status==='create'&&/Turned Off/.test(st(r.d,2).message)&&st(r.d,3).status==='update','replace: new + update + turned off');
ok(sql(`SELECT is_active FROM employee_payment_accounts WHERE employee_id=${e2} AND provider='bKash'`)==='0','bKash turned Off (kept)');
ok(sql(`SELECT SUM(percentage) FROM employee_payment_accounts WHERE employee_id=${e2} AND is_active=1`)==='100.00','active total 100');
// replace with an error row -> nothing for that employee
const before=sql(`SELECT GROUP_CONCAT(CONCAT(id,is_active,percentage)) FROM employee_payment_accounts WHERE employee_id=${e2}`);
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1102',account_type:'Cash',percentage:50},{__row:3,employee_id:'SG-1102',account_type:'Bank',account_number:'5',routing_number:'12',percentage:50}],dry_run:false,mode:'replace'});
ok(r.d.summary.error===2 && /Routing/.test(st(r.d,3).message),'bad routing row blocks the whole employee');
ok(sql(`SELECT GROUP_CONCAT(CONCAT(id,is_active,percentage)) FROM employee_payment_accounts WHERE employee_id=${e2}`)===before,'nothing changed for that employee');
// duplicate in sheet & missing pct with 2 rows
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1101',account_type:'Bank',account_number:'1'},{__row:3,employee_id:'SG-1101',account_type:'Bank',account_number:'2'}],dry_run:true,mode:'replace'});
ok(r.d.summary.error===2&&/Percentage/.test(r.d.results[0].message),'2 rows, no % -> error');
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1101',account_type:'Bank',account_number:'1',percentage:20},{__row:3,employee_id:'SG-1101',account_type:'Bank',account_number:'1 ',percentage:20}],dry_run:true,mode:'add'});
ok(r.d.summary.error===2&&/repeats/.test(r.d.results[0].message),'duplicate account in sheet -> error');
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1101',account_type:'MFS',provider:'Nagad',account_number:'01811-22233',percentage:20}],dry_run:true,mode:'add'});
ok(r.d.results[0].status==='error'&&/11 digits/.test(r.d.results[0].message),'bad MFS number -> error');
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1101',account_type:'Bank',account_number:'1051100012345',percentage:20}],dry_run:true,mode:'add'});
ok(r.d.results[0].status==='error'&&/Abdul Hamid's \(SG-1102\)/.test(r.d.results[0].message),'number already another employee -> error: '+r.d.results[0].message);
r=await call(T,'POST','/api/data-import/payment_accounts',{rows:[{__row:2,employee_id:'SG-1101',account_type:'bKash',account_number:'8801555000111',percentage:20},{__row:3,employee_id:'SG-1103',account_type:'bKash',account_number:'01555000111',percentage:20}],dry_run:true,mode:'replace'});
ok(r.d.results[0].status==='create'&&r.d.results[1].status==='error'&&/SG-1101/.test(r.d.results[1].message),'same number twice in sheet for 2 people -> second errors');
// current export
r=await call(T,'GET','/api/data-import/payment_accounts/current');
ok(r.s===200 && r.d.some(x=>x.employee_id==='SG-1102'&&x.routing_number==='090261725') && !r.d.some(x=>x.provider==='bKash'&&x.employee_id==='SG-1102'),'current export: active only, with routing');
// Payment tab API
r=await call(T,'GET',`/api/employees/${e2}/payment-accounts`);
ok(r.d.some(a=>a.account_name==='Abdul Hamid'&&a.routing_number==='090261725'),'Payment tab GET has new fields');
const e1=sql("SELECT id FROM all_employees WHERE employee_id='SG-1101'");
r=await call(T,'POST',`/api/employees/${e1}/payment-accounts`,{account_type:'bank',account_label:'B',account_number:'77',routing_number:'123',percentage:10});
ok(r.s===400&&/9 digits/.test(r.d.error),'Payment tab: bad routing -> 400');
r=await call(T,'POST',`/api/employees/${e1}/payment-accounts`,{account_type:'bank',account_label:'B',account_number:'77',routing_number:'090261725',account_name:'Karim',percentage:10});
ok(r.s===201,'Payment tab: add with routing');
ok(sql(`SELECT CONCAT(routing_number,'/',account_name) FROM employee_payment_accounts WHERE id=${r.d.id}`)==='090261725/Karim','saved');
// permission: admin without the tick
sql("DELETE FROM users WHERE email='payimp@credence.test'");
const hash=sql("SELECT password_hash FROM users WHERE email='admin@credence.test'");
sql(`INSERT INTO users (name,email,password_hash,role) VALUES ('PayImp Tester','payimp@credence.test','${hash.replace(/\$/g,'\\$')}','admin')`);
const uid=sql("SELECT id FROM users WHERE email='payimp@credence.test'");
sql(`INSERT INTO admin_module_permissions (user_id,module_key) VALUES (${uid},'employees'),(${uid},'data_import')`);
sql(`INSERT INTO admin_module_permission_layers (user_id,module_key,layer_key) VALUES (${uid},'data_import','import_employees')`);
const T2=await login('payimp@credence.test','ProbePass123');
r=await call(T2,'GET','/api/data-import/kinds');
ok(r.s===200 && !r.d.kinds.some(k=>k.key==='payment_accounts'),'no tick: kind hidden');
r=await call(T2,'POST','/api/data-import/payment_accounts',{rows,dry_run:true,mode:'add'});
ok(r.s===403,'no tick: POST 403');
r=await call(T2,'GET','/api/data-import/payment_accounts/current');
ok(r.s===403,'no tick: current 403');
sql(`INSERT INTO admin_module_permission_layers (user_id,module_key,layer_key) VALUES (${uid},'data_import','import_payment_accounts')`);
r=await call(T2,'GET','/api/data-import/kinds');
ok(r.d.kinds.some(k=>k.key==='payment_accounts'),'with tick: kind shown');
r=await call(T2,'GET','/api/data-import/payment_accounts/current');
ok(r.s===200,'with tick: current 200');
sql(`DELETE FROM admin_module_permission_layers WHERE user_id=${uid}`); sql(`DELETE FROM admin_module_permissions WHERE user_id=${uid}`); sql(`DELETE FROM users WHERE id=${uid}`);
console.log(fails?`${fails} FAILED`:'ALL PASS');
