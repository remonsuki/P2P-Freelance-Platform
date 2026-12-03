const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {Pool}=require('pg');
const {connectionOptions,assertConfigured}=require('../../db');
const {migrate}=require('../../scripts/migrate');
const {audit}=require('../../scripts/audit');
const {createApp}=require('../../server');
const {createChainService}=require('../../chain');
const {sepoliaPaymentRpc}=require('../helpers/sepoliaPaymentRpc');
const {Wallet}=require('ethers');
const {registerAccount}=require('../helpers/register');

test('SKILL HTTP and PostgreSQL integration with mocked Sepolia RPC responses',async t=>{
  const env=process.env.TEST_DATABASE_URL?{DATABASE_URL:process.env.TEST_DATABASE_URL}:process.env;
  assertConfigured(env);
  const pool=new Pool(connectionOptions(env));
  const schema='yunbarter_chain_'+randomBytes(8).toString('hex');
  let server;
  t.after(async()=>{
    if(server?.listening) await new Promise(resolve=>server.close(resolve));
    try{await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);}finally{await pool.end();}
  });
  await pool.query(`CREATE SCHEMA "${schema}"`);
  const db={async connect(){const c=await pool.connect();try{await c.query("SELECT set_config('search_path',$1,false)",[schema]);return c;}catch(e){c.release();throw e;}},async query(sql,values){const c=await db.connect();try{return await c.query(sql,values);}finally{c.release();}}};
  await migrate(db);
  const f=sepoliaPaymentRpc();
  const wallets=Array.from({length:4},()=>Wallet.createRandom());
  const chain=createChainService({CHAIN_ENABLED:'true',CHAIN_ID:'11155111',CHAIN_RPC_URL:'https://ethereum-sepolia-rpc.publicnode.com',CHAIN_CONFIRMATIONS:'2',SKILL_TOKEN_ADDRESS:f.tokenAddress,SKILL_ESCROW_ADDRESS:f.escrowAddress,CHAIN_QUOTE_PRIVATE_KEY:f.signer.privateKey},{provider:f.provider});
  let base;
  async function start(){server=createApp({db,chain,secureCookies:false}).listen(0,'127.0.0.1');await once(server,'listening');base=`http://127.0.0.1:${server.address().port}`;}
  await start();
  async function request(method,route,body,cookie){
    const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json',Origin:'http://localhost:5173',...(cookie?{Cookie:cookie}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json(),cookie:r.headers.getSetCookie()[0]?.split(';')[0]};
  }
  const ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.body));return r.body;};
  async function register(email,name,wallet){const r=await registerAccount(request,{email,password:'test-password-123',userName:name},wallet);ok(r,201);return {...r.body,cookie:r.cookie};}
  const student=await register('s@chain.example','Chain Student',wallets[1]);
  const teacher=await register('t@chain.example','Chain Teacher',wallets[2]);
  const other=await register('o@chain.example','Other',wallets[3]);
  async function bind(user,wallet){const result=await request('POST','/api/chain/wallet/challenge',{walletAddress:wallet.address},user.cookie);if(result.status!==200)return result;return request('POST','/api/chain/wallet/verify',{signature:await wallet.signMessage(result.body.message)},user.cookie);}
  const wallet=async u=>ok(await request('GET','/api/user/wallet',undefined,u.cookie));
  const sync=async(p,u=student)=>ok(await request('POST',`/api/chain/payments/${p.paymentId}/sync`,{},u.cookie));
  const funding=p=>f.observePayment('fund',p.quote,p.signature);
  const bookings=async u=>ok(await request('GET','/api/bookings',undefined,u.cookie));
  const advanceTo=timestamp=>f.advance(Number(timestamp)+1);
  const intermediary='0x'+'3'.repeat(40);
  await t.test('configuration is checked and wallet proof is session-bound, single-use and cannot be forged',async()=>{
    const config=ok(await request('GET','/api/chain/config'));
    assert.equal(config.enabled,true);assert.equal(config.walletNetwork.chainId,'0xaa36a7');
    assert.equal(config.walletNetwork.nativeCurrency.symbol,'ETH');
    const legacyWallet=Wallet.createRandom();
    await db.query("INSERT INTO users(email,password_hash,username) SELECT 'legacy@chain.example',password_hash,'Legacy' FROM users WHERE user_id=$1",[student.userId]);
    const login=await request('POST','/api/auth/login',{email:'legacy@chain.example',password:'test-password-123'});ok(login);
    const legacy={...login.body,cookie:login.cookie};
    const c=ok(await request('POST','/api/chain/wallet/challenge',{walletAddress:legacyWallet.address},legacy.cookie));
    assert.equal((await request('POST','/api/chain/wallet/verify',{signature:await wallets[3].signMessage(c.message)},legacy.cookie)).status,403);
    const signature=await legacyWallet.signMessage(c.message);
    ok(await request('POST','/api/chain/wallet/verify',{signature},legacy.cookie));
    assert.equal((await request('POST','/api/chain/wallet/verify',{signature},legacy.cookie)).status,409);
    assert.equal((await wallet(student)).verifiedWalletAddress,wallets[1].address.toLowerCase());
    ok(await bind(teacher,wallets[2]));ok(await bind(other,wallets[3]));
    const challenge=ok(await request('POST','/api/chain/wallet/challenge',{walletAddress:wallets[3].address},other.cookie));
    const loggedIn=await request('POST','/api/auth/login',{email:'o@chain.example',password:'test-password-123'},other.cookie);ok(loggedIn);
    other.cookie=loggedIn.cookie;
    assert.equal((await request('POST','/api/chain/wallet/verify',{signature:await wallets[3].signMessage(challenge.message)},other.cookie)).status,409);
    assert.equal((await bind(other,wallets[1])).status,409);
  });
  const {rows:[dates]}=await db.query("SELECT ((NOW() AT TIME ZONE 'Asia/Taipei')::date+2)::text d1,((NOW() AT TIME ZONE 'Asia/Taipei')::date+3)::text d2,((NOW() AT TIME ZONE 'Asia/Taipei')::date+4)::text d3");
  const slots=[dates.d1,dates.d2,dates.d3].map(d=>d+'|Morning');
  ok(await request('PUT','/api/user/profile',{userName:'Chain Teacher',availableTimes:slots},teacher.cookie));
  const course=ok(await request('POST','/api/teachers',{skill:'Chain course',category:'程式',price:'2.123456',description:'Escrow test'},teacher.cookie),201);
  const quote=async(timeSlot=slots[0])=>ok(await request('POST','/api/chain/quotes',{courseId:course.id,timeSlot,expectedUserId:student.userId,amount:'0.000001',teacher:wallets[3].address},student.cookie),201);
  let p;
  await t.test('server sets exact amount and recipient, reserves the teacher slot, and reuses a resumable quote',async()=>{
    p=await quote();assert.equal(p.quote.amount,'2123456000000000000');assert.equal(p.quote.teacher,wallets[2].address);
    assert.equal((await quote()).paymentId,p.paymentId);
    assert.equal((await request('POST','/api/bookings',{courseId:course.id,timeSlot:slots[0]},other.cookie)).status,410);
    assert.equal((await request('POST','/api/bookings',{courseId:course.id,timeSlot:slots[1],txHash:'0x'+'a'.repeat(64)},student.cookie)).status,410);
    assert.equal((await request('POST',`/api/chain/payments/${p.paymentId}/sync`,{},other.cookie)).status,403);
    assert.equal((await request('DELETE',`/api/teachers/${course.id}`,undefined,teacher.cookie)).status,409);
  });
  await t.test('confirmation depth is respected, retries are idempotent, and database contains no balances',async()=>{
    f.observePayment('fund',p.quote,p.signature,intermediary);
    assert.equal((await sync(p)).status,'quoted');
    assert.equal((await bookings(student)).length,0);
    f.advance();
    const getReceipt=f.provider.getTransactionReceipt;
    f.provider.getTransactionReceipt=async hash=>{
      const receipt=await getReceipt(hash);
      return receipt?.to===intermediary ? {...receipt,logs:receipt.logs.map(log=>({...log,address:intermediary}))} : receipt;
    };
    try {
      assert.equal((await request('POST',`/api/chain/payments/${p.paymentId}/sync`,{},student.cookie)).status,502);
      assert.equal((await bookings(student)).length,0);
    } finally { f.provider.getTransactionReceipt=getReceipt; }

    const getLogs=f.provider.getLogs;
    f.provider.getLogs=async filter=>{
      if(filter.address===f.tokenAddress) throw Object.assign(new Error('Wallet history unavailable'),{code:'TIMEOUT'});
      return getLogs(filter);
    };
    try {
      const refreshed=ok(await request('POST','/api/chain/payments/sync',{},student.cookie));
      assert.deepEqual(refreshed.syncErrors,[]);
      assert.equal(refreshed.payments.find(payment=>payment.paymentId===p.paymentId).status,'funded');
    } finally { f.provider.getLogs=getLogs; }
    assert.equal(ok(await request('GET','/api/chain/payments',undefined,student.cookie)).payments.find(order=>order.paymentId===p.paymentId).canOperate,true);
    await Promise.all([sync(p),sync(p)]);
    const orders=await bookings(student);assert.equal(orders.length,1);assert.equal(orders[0].paymentMethod,'skill');
    assert.equal(Object.hasOwn(await wallet(student),'balance'),false);assert.equal(Object.hasOwn(await wallet(teacher),'balance'),false);
    assert.equal(Object.hasOwn(await wallet(student),'transactions'),false);
    assert.equal((await request('POST',`/api/bookings/${orders[0].id}/cancel`,{},student.cookie)).status,410);
    const bad={...p.quote,amount:'1'};await db.query('UPDATE chain_payments SET quote=$1 WHERE payment_id=$2',[bad,p.paymentId]);
    assert.equal((await request('POST',`/api/chain/payments/${p.paymentId}/sync`,{},student.cookie)).status,502);
    await db.query('UPDATE chain_payments SET quote=$1 WHERE payment_id=$2',[p.quote,p.paymentId]);
  });
  await t.test('settlement made while backend is offline is recovered after restart; cancellation refunds once',async()=>{
    await new Promise(resolve=>server.close(resolve));
    f.observePayment('cancel',p.quote,undefined,intermediary);f.advance();
    await start();
    const deadline=Date.now()+8000;
    let payment;
    do {
      const list=ok(await request('GET','/api/chain/payments',undefined,student.cookie));
      payment=list.payments.find(order=>order.paymentId===p.paymentId);
      if(payment?.status==='refunded')break;
      await delay(100);
    } while(Date.now()<deadline);
    assert.equal(payment?.status,'refunded');
    await sync(p);assert.equal((await bookings(student))[0].status,'REFUNDED');
    assert.equal(Object.hasOwn(await wallet(student),'balance'),false);
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM legacy_point_transactions')).rows[0].n,0);
    const retry=await quote(slots[0]);
    await sync(p);
    assert.equal((await request('POST','/api/bookings',{courseId:course.id,timeSlot:slots[0]},other.cookie)).status,410,'old refund re-sync must not clear a newer quote hold');
    assert.equal((await sync(retry)).status,'quoted');
    assert.equal((await audit(db)).counts.mismatched_slot_flags,0);
  });
  await t.test('unpaid quotes release only after the deadline passes on the confirmed chain',async()=>{
    const expired=await quote(slots[1]);advanceTo(expired.quote.deadline);f.advance();
    assert.equal((await sync(expired)).status,'expired');
    p=await quote(slots[1]);assert.notEqual(p.paymentId,expired.paymentId);
  });
  await t.test('a confirmed completion updates bookings and permits a student review',async()=>{
    funding(p);f.advance();await sync(p);
    advanceTo(p.quote.endsAt);
    f.observePayment('complete',p.quote);f.advance();
    assert.equal((await sync(p)).status,'released');
    const order=(await bookings(student)).find(b=>b.chainPaymentId===p.paymentId);assert.equal(order.status,'COMPLETED');
    assert.equal(ok(await request('GET','/api/user/profile',undefined,teacher.cookie)).teacherRating,null);
    ok(await request('POST',`/api/chain/payments/${p.paymentId}/review`,{rating:5,review:'真實鏈上完課'},student.cookie));
    assert.equal(ok(await request('GET','/api/user/profile',undefined,teacher.cookie)).teacherRating,5);
    assert.equal((await bookings(student)).find(b=>b.id===order.id).review,'真實鏈上完課');
    assert.equal((await request('POST',`/api/bookings/${order.id}/complete`,{rating:5},student.cookie)).status,410);
    assert.equal(Object.hasOwn(await wallet(teacher),'balance'),false);
  });
  await t.test('disputes and teacher refunds are reconciled without double credit',async()=>{
    const disputed=await quote(slots[2]);funding(disputed);f.advance();await sync(disputed);
    advanceTo(disputed.quote.startsAt);
    f.observePayment('dispute',disputed.quote,undefined,intermediary);f.advance();
    const dispute=await sync(disputed);
    assert.equal(dispute.status,'disputed');
    const {rows:[disputeReceipt]}=await db.query('SELECT payment_id,token_transfers FROM chain_transaction_records WHERE tx_hash=$1',[dispute.txHash]);
    assert.deepEqual(disputeReceipt,{payment_id:disputed.paymentId,token_transfers:[]});
    ok(await request('POST',`/api/chain/payments/${disputed.paymentId}/reason`,{reason:'課程爭議'},student.cookie));
    f.observePayment('refund',disputed.quote);f.advance();
    assert.equal((await sync(disputed)).status,'refunded');await sync(disputed);
    assert.equal(Object.hasOwn(await wallet(student),'balance'),false);assert.equal(Object.hasOwn(await wallet(teacher),'balance'),false);
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM legacy_point_transactions')).rows[0].n,0);
  });
  await t.test('all payment stages and approvals are backed up once; history is private and survives RPC outages',async()=>{
    const deadline=Date.now()+8000;
    let hist;
    do {
      hist=ok(await request('GET','/api/chain/transactions',undefined,student.cookie));
      if(hist.transactions.some(r=>r.action==='approve')) break;
      await delay(100);
    } while(Date.now()<deadline);
    assert.equal(hist.syncError,null);
    assert.ok(hist.transactions.some(r=>r.action==='approve'));
    assert.ok(hist.transactions.some(r=>r.action==='fund'));
    assert.ok(hist.transactions.some(r=>r.action==='refund'));
    assert.ok(hist.transactions.some(r=>r.action==='complete'));
    const row=hist.transactions.find(r=>r.action==='complete');
    assert.ok(BigInt(row.fee_wei)>0n);assert.equal(row.status,1);
    const full=(await db.query('SELECT receipt_json,transaction_json FROM chain_transaction_records WHERE tx_hash=$1',[row.tx_hash])).rows[0];
    assert.equal(full.receipt_json.hash,row.tx_hash);assert.ok(full.receipt_json.logs.length);assert.ok(full.transaction_json.data);
    const count=(await db.query('SELECT COUNT(*)::int n FROM chain_transaction_records')).rows[0].n;
    ok(await request('POST','/api/chain/transactions/sync',{txHash:row.tx_hash,amount:99999,status:0},student.cookie));
    ok(await request('POST','/api/chain/transactions/sync',{txHash:row.tx_hash},student.cookie));
    assert.equal((await db.query('SELECT COUNT(*)::int n FROM chain_transaction_records')).rows[0].n,count);
    assert.equal((await request('POST','/api/chain/transactions/sync',{txHash:row.tx_hash},other.cookie)).status,403);
    assert.deepEqual(ok(await request('GET','/api/chain/transactions',undefined,other.cookie)).transactions,[]);
    const pending=ok(await request('POST','/api/chain/transactions/sync',{txHash:'0x'+'a'.repeat(64)},student.cookie));assert.equal(pending.pending,true);
    assert.equal((await audit(db)).counts.stored_balance_columns,0);
    assert.equal((await audit(db)).counts.payments_missing_funding_backup,0);
    assert.equal((await audit(db)).counts.payments_missing_latest_backup,0);
    await db.query('UPDATE chain_payments SET chain_id=1 WHERE payment_id=$1',[p.paymentId]);
    const historical=ok(await request('GET','/api/chain/payments',undefined,student.cookie)).payments.find(payment=>payment.paymentId===p.paymentId);
    assert.equal(historical.status,'released');
    assert.equal(historical.canOperate,false);
    assert.equal(historical.explorer,'');
    assert.equal((await request('POST',`/api/chain/payments/${p.paymentId}/sync`,{},student.cookie)).status,409);
    await new Promise(resolve=>server.close(resolve));
    server=createApp({db,chain:null,secureCookies:false}).listen(0,'127.0.0.1');await once(server,'listening');base='http://127.0.0.1:'+server.address().port;
    assert.equal(ok(await request('GET','/api/chain/transactions',undefined,student.cookie)).transactions.length,hist.transactions.length);
    const archivedPayments=ok(await request('GET','/api/chain/payments',undefined,student.cookie)).payments;
    assert.ok(archivedPayments.some(payment=>payment.status==='released'));
    assert.ok(archivedPayments.some(payment=>payment.status==='refunded'));
    assert.ok(archivedPayments.every(payment=>payment.canOperate===false));
  });
});
