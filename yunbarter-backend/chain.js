const { randomBytes } = require('node:crypto');
const { Contract, FetchRequest, JsonRpcProvider, Wallet, Interface, getAddress, parseUnits, TypedDataEncoder, solidityPackedKeccak256 } = require('ethers');
const protocol = require('../blockchain/protocol.json');
const { SEPOLIA_CHAIN_ID, sepoliaChainId, sepoliaRpcUrl } = require('../blockchain/sepolia');
const {createChainHistory,historyForUser}=require('./chainHistory');
const {walletNetwork}=require('./walletNetwork');
const { transaction } = require('./db');
const { HttpError, slot, id } = require('./marketplace');

const states = ['quoted','funded','disputed','released','refunded'];
const active = "('quoted','funded','disputed')";
const explorer = 'https://sepolia.etherscan.io';
const transientRpcCodes = new Set(['TIMEOUT', 'SERVER_ERROR', 'NETWORK_ERROR', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT']);
const rpcUnavailable = () => new HttpError(503, '目前無法連線至鏈上 RPC，請稍後重試');
const networkChanged = error => error?.code === 'NETWORK_ERROR' && error.event === 'changed';
const isTransientRpc = error => transientRpcCodes.has(error?.code) && !networkChanged(error);
const reference = value => {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/.test(value)) throw new HttpError(400,'付款編號格式不正確');
  return value;
};

function createChainService(env = process.env, overrides = {}) {
  if (env.CHAIN_ENABLED !== 'true') return null;
  const chainId = sepoliaChainId(env.CHAIN_ID);
  const confirmations = Number(env.CHAIN_CONFIRMATIONS || 2);
  if (!Number.isInteger(confirmations) || confirmations < 1 || confirmations > 64) throw new Error('CHAIN_CONFIRMATIONS 必須為 1 至 64');
  if (!env.CHAIN_RPC_URL || !env.CHAIN_QUOTE_PRIVATE_KEY) throw new Error('請設定鏈上 RPC 與報價簽章金鑰');
  let provider = overrides.provider;
  if (!provider) {
    const rpcRequest = new FetchRequest(sepoliaRpcUrl(env.CHAIN_RPC_URL, 'CHAIN_RPC_URL').href);
    rpcRequest.timeout = 6000;
    // Sepolia endpoints may support single JSON-RPC requests without supporting batches.
    provider = new JsonRpcProvider(rpcRequest, chainId, { cacheTimeout: -1, batchMaxCount: 1 });
  }
  const signer = new Wallet(env.CHAIN_QUOTE_PRIVATE_KEY);
  const tokenAddress = getAddress(env.SKILL_TOKEN_ADDRESS);
  const escrowAddress = getAddress(env.SKILL_ESCROW_ADDRESS);
  const escrow = new Contract(escrowAddress, protocol.abi, provider);
  const domain = { name: protocol.name, version: protocol.version, chainId, verifyingContract: escrowAddress };
  const abi = new Interface(protocol.abi);
  const browserNetwork=walletNetwork(env);
  const startBlock=Number(env.CHAIN_START_BLOCK||0);
  if(!Number.isSafeInteger(startBlock)||startBlock<0) throw new Error('CHAIN_START_BLOCK 格式不正確');
  const history=createChainHistory({provider,chainId,confirmations,tokenAddress,escrowAddress,startBlock});
  async function readRpc(read) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await read(); }
      catch (error) { if (!isTransientRpc(error)) throw error; }
    }
    throw rpcUnavailable();
  }
  async function readBlock(tag) {
    return readRpc(async () => {
      const block = await provider.getBlock(tag);
      if (block) return block;
      throw Object.assign(new Error('RPC did not return a block'), { code: 'SERVER_ERROR' });
    });
  }
  async function readContractMetadata(read, invalidContract) {
    try { return await readRpc(read); }
    catch (error) {
      // Missing or incompatible contract methods can revert or return undecodable bytes.
      if ((error?.code === 'CALL_EXCEPTION' && (error.data != null || error.info?.error?.code === 3))
        || (error?.code === 'BAD_DATA' && typeof error.value === 'string')) {
        throw new HttpError(503, invalidContract);
      }
      throw error;
    }
  }
  const wrongNetwork = '後端 RPC 未連到 Ethereum Sepolia（11155111），請由管理者確認網路設定';
  let readiness;
  async function ready() {
    if (!readiness) readiness = (async () => {
      if ((await readRpc(() => provider.getNetwork())).chainId !== BigInt(chainId)) throw new HttpError(503, wrongNetwork);
      if (await readRpc(() => provider.getCode(escrowAddress)) === '0x') {
        throw new HttpError(503, 'Sepolia 上找不到託管合約，請由管理者確認託管合約地址');
      }
      if (await readRpc(() => provider.getCode(tokenAddress)) === '0x') {
        throw new HttpError(503, 'Sepolia 上找不到 SKILL 代幣合約，請由管理者確認代幣地址');
      }
      const invalidEscrow = '託管合約的版本或 SKILL 代幣地址不符，請由管理者確認合約設定';
      if (await readContractMetadata(() => escrow.version(), invalidEscrow) !== 1n
        || getAddress(await readContractMetadata(() => escrow.token(), invalidEscrow)) !== tokenAddress) {
        throw new HttpError(503, invalidEscrow);
      }
      if (getAddress(await readContractMetadata(() => escrow.quoteSigner(), invalidEscrow)) !== signer.address) {
        throw new HttpError(503, '後端報價簽章與託管合約指定的地址不符，請由管理者確認報價設定');
      }
      const token = new Contract(tokenAddress, ['function decimals() view returns(uint8)','function symbol() view returns(string)'], provider);
      const invalidToken = 'Sepolia 代幣的符號或小數位數不符，請由管理者確認 18 位小數的 SKILL 代幣設定';
      if (await readContractMetadata(() => token.decimals(), invalidToken) !== 18n
        || await readContractMetadata(() => token.symbol(), invalidToken) !== 'SKILL') {
        throw new HttpError(503, invalidToken);
      }
    })().catch(error => {
      readiness = undefined;
      if (error instanceof HttpError) throw error;
      if (networkChanged(error)) throw new HttpError(503, wrongNetwork);
      throw new HttpError(503, '目前無法透過 Sepolia RPC 驗證鏈上設定，請由管理者確認後端 RPC 設定');
    });
    await readiness;
  }
  function config() { return { enabled:true, chainId, confirmations, tokenAddress, escrowAddress, symbol:'SKILL', decimals:18,
    explorer, quoteSigner:signer.address,walletNetwork:browserNetwork }; }
  function matchesPayment(p) {
    return Number(p.chain_id) === chainId
      && getAddress(p.escrow_address) === escrowAddress
      && getAddress(p.token_address) === tokenAddress;
  }
  function dto(p, userId) {
    return { paymentId:p.payment_id, courseId:Number(p.course_id), courseTitle:p.course_title, teacherName:p.teacher_name, studentName:p.student_name,
      amount:String(p.price), status:p.status, role:String(p.student_id)===String(userId)?'student':'teacher',
      chainId:Number(p.chain_id), tokenAddress:p.token_address, escrowAddress:p.escrow_address, quote:p.quote, signature:p.signature,
      expiresAt:p.expires_at, txHash:p.last_tx_hash, fundedTxHash:p.funded_tx_hash, disputeReason:p.dispute_reason || '' };
  }
  async function eventTransaction(paymentId, blockNumber, state) {
    const eventTopic = abi.getEvent('PaymentStateChanged').topicHash;
    const logs = await readRpc(() => provider.getLogs({ address:escrowAddress, fromBlock:blockNumber, toBlock:blockNumber,
      topics:[eventTopic,paymentId] }));
    const log = logs.findLast(l => !l.removed && l.address.toLowerCase() === escrowAddress.toLowerCase()
      && l.topics[0] === eventTopic && l.topics[1] === paymentId && Number(abi.parseLog(l).args.state) === state);
    if (!log) throw new HttpError(502,'找不到託管合約的付款狀態事件');
    const [receipt,block] = await Promise.all([readRpc(() => provider.getTransactionReceipt(log.transactionHash)), readBlock(blockNumber)]);
    // A smart wallet can call escrow internally. Verify the escrow event in the confirmed receipt.
    if (!receipt || receipt.status !== 1 || receipt.hash !== log.transactionHash
      || receipt.blockNumber !== blockNumber || receipt.blockHash !== block.hash
      || !receipt.logs.some(event => !event.removed && event.address.toLowerCase() === escrowAddress.toLowerCase()
        && event.index === log.index && event.data === log.data && event.topics.length === log.topics.length
        && event.topics.every((topic, index) => topic === log.topics[index]))) {
      throw new HttpError(502,'鏈上收據尚未確認或缺少對應的託管合約事件');
    }
    return receipt.hash;
  }
  async function sync(db, paymentId, userId = null) {
    const { rows:[original] } = await db.query('SELECT * FROM chain_payments WHERE payment_id=$1',[reference(paymentId)]);
    if (!original) throw new HttpError(404,'找不到鏈上付款');
    if (userId !== null && ![String(original.student_id),String(original.teacher_id)].includes(String(userId))) throw new HttpError(403,'無法查看其他人的付款');
    if (!matchesPayment(original)) throw new HttpError(409,'此付款所屬的網路或合約目前只供查閱');
    await ready();
    const head = await readBlock('latest');
    const blockNumber = Math.max(0, head.number - confirmations + 1);
    const confirmedBlock = await readBlock(blockNumber);
    const payment = await readRpc(() => escrow.getPayment(paymentId,{blockTag:blockNumber}));
    const state = Number(payment.state);
    if (state > 0) {
      const actual = Object.fromEntries(protocol.types.Quote.map(f=>[f.name,payment.quote[f.name].toString()]));
      if (TypedDataEncoder.hash(domain,protocol.types,actual) !== TypedDataEncoder.hash(domain,protocol.types,original.quote)) throw new HttpError(502,'鏈上付款的金額、時段或收付款地址與報價不符');
    }
    const txHash = state ? await eventTransaction(paymentId,Number(payment.changedBlock),state) : null;
    const fundedHash = state === 1 ? txHash : state ? await eventTransaction(paymentId,Number(payment.fundedBlock),1) : null;
    if(state) {
      // Back up this payment’s events. Wallet-wide history has its own sync endpoint.
      await readRpc(() => history.payment(db,paymentId,Number(payment.fundedBlock),Number(payment.changedBlock)));
    }
    const status = state ? states[state] : confirmedBlock.timestamp > Number(original.quote.deadline) ? 'expired' : 'quoted';
    return transaction(db,async client=>{
      await client.query('SELECT user_id FROM users WHERE user_id=ANY($1::bigint[]) ORDER BY user_id FOR UPDATE',[[original.student_id,original.teacher_id]]);
      const {rows:[p]}=await client.query('SELECT * FROM chain_payments WHERE payment_id=$1 FOR UPDATE',[paymentId]);
      if (Number(p.synced_block)>blockNumber) return dto(p,userId);
      if (p.status==='expired' && state>0) throw new HttpError(502,'付款確認出現超出確認深度的鏈重組，請人工核對');
      await client.query('UPDATE chain_payments SET status=$2,last_tx_hash=$3,funded_tx_hash=$4,synced_block=$5,updated_at=NOW() WHERE payment_id=$1', [paymentId,status,txHash,fundedHash,blockNumber]);
      if (status === 'expired') {
        await client.query(`UPDATE classes SET is_booked=FALSE WHERE class_id=$1
          AND NOT EXISTS(SELECT 1 FROM bookings WHERE class_id=$1 AND archived_at IS NULL AND status IN ('confirmed','disputed','completed'))
          AND NOT EXISTS(SELECT 1 FROM chain_payments WHERE class_id=$1 AND status IN ('quoted','funded','disputed','released'))`,[p.class_id]);
      } else if (state>0) {
        const bookingStatus={funded:'confirmed',disputed:'disputed',released:'completed',refunded:'cancelled'}[status];
        const paymentStatus={funded:'escrowed',disputed:'escrowed',released:'released',refunded:'refunded'}[status];
        await client.query(`INSERT INTO bookings(student_id,teacher_id,class_id,points_spent,course_title,teacher_name,student_name,scheduled_date,slot_type,payment_method,chain_payment_id,status,payment_status,tx_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'skill',$10,$11,$12,$13)
          ON CONFLICT(chain_payment_id) DO UPDATE SET status=EXCLUDED.status,payment_status=EXCLUDED.payment_status,tx_hash=EXCLUDED.tx_hash,
            completed_at=CASE WHEN EXCLUDED.status='completed' THEN COALESCE(bookings.completed_at,NOW()) ELSE bookings.completed_at END,
            refunded_at=CASE WHEN EXCLUDED.status='cancelled' THEN COALESCE(bookings.refunded_at,NOW()) ELSE bookings.refunded_at END,updated_at=NOW()`,
          [p.student_id,p.teacher_id,p.class_id,p.price,p.course_title,p.teacher_name,p.student_name,p.scheduled_date,p.slot_type,p.payment_id,bookingStatus,paymentStatus,txHash]);
        // The contract settles funds; the database stores order and receipt backups only.
      }
      return dto({...p,status,last_tx_hash:txHash,funded_tx_hash:fundedHash},userId);
    });
  }
  async function reconcile(db, userId = null, { force = false } = {}) {
    const {rows}=await db.query(`SELECT payment_id FROM chain_payments WHERE status IN ${active}
      AND ($1::bigint IS NULL OR student_id=$1 OR teacher_id=$1)
      AND chain_id=$2 AND LOWER(token_address)=$3 AND LOWER(escrow_address)=$4 ORDER BY updated_at,payment_id LIMIT $5`,
      [userId,chainId,tokenAddress.toLowerCase(),escrowAddress.toLowerCase(),force ? null : 50]);
    const errors=[];
    for(const p of rows) {
      try { await sync(db,p.payment_id,userId); }
      catch(error) { errors.push(error instanceof HttpError ? error.message : '目前無法同步鏈上付款'); }
    }
    return errors;
  }
  async function quote(db,userId,body,signal) {
    signal?.throwIfAborted();
    const chosen=slot(body.timeSlot),courseId=id(body.courseId);
    const {rows:[ref]}=await db.query('SELECT teacher_id FROM courses WHERE course_id=$1',[courseId]);
    if(!ref) throw new HttpError(404,'找不到課程');
    if(String(userId)===String(ref.teacher_id)) throw new HttpError(400,'不能預約自己的課程');
    await ready();
    // Reconcile before locking. Quotes created concurrently are checked again inside the transaction.
    const {rows:conflicts}=await db.query(`SELECT payment_id FROM chain_payments WHERE status IN ${active}
      AND scheduled_date=$1 AND slot_type=$2 AND (teacher_id=$3 OR student_id=$4) ORDER BY payment_id`,
      [chosen.date,chosen.type,ref.teacher_id,userId]);
    for(const conflict of conflicts) {
      signal?.throwIfAborted();
      try { await sync(db,conflict.payment_id); }
      catch(error) {
        if (error instanceof HttpError && error.status === 503) throw new HttpError(503,'此時段的鏈上付款尚未完成同步，請稍後重試');
        throw error;
      }
    }
    const head=await readBlock('latest');
    signal?.throwIfAborted();
    return transaction(db,async client=>{
      await client.query('SELECT user_id FROM users WHERE user_id=ANY($1::bigint[]) ORDER BY user_id FOR UPDATE',[[ref.teacher_id,userId]]);
      const {rows:[student]}=await client.query('SELECT * FROM users WHERE user_id=$1',[userId]);
      const {rows:[teacher]}=await client.query('SELECT * FROM users WHERE user_id=$1',[ref.teacher_id]);
      if(!student.verified_wallet_address || !teacher.verified_wallet_address) throw new HttpError(409,'學生與老師都必須先至錢包頁簽章驗證交易錢包');
      if(student.verified_wallet_address===teacher.verified_wallet_address) throw new HttpError(400,'收付款錢包不可相同');
      const {rows:[course]}=await client.query('SELECT * FROM courses WHERE course_id=$1 AND is_active FOR UPDATE',[courseId]);
      if(!course) throw new HttpError(404,'課程已下架');
      if(String(course.teacher_id)!==String(ref.teacher_id)) throw new HttpError(409,'課程資料已變更，請重新整理後再試');
      const {rows:[existing]}=await client.query("SELECT * FROM chain_payments WHERE student_id=$1 AND course_id=$2 AND scheduled_date=$3 AND slot_type=$4 AND status='quoted'",[userId,courseId,chosen.date,chosen.type]);
      if(existing) return dto(existing,userId);
      const {rows:[c]}=await client.query(`SELECT c.*,EXTRACT(EPOCH FROM (c.class_date+c.start_time) AT TIME ZONE 'Asia/Taipei')::bigint AS starts,
        EXTRACT(EPOCH FROM (c.class_date+c.end_time) AT TIME ZONE 'Asia/Taipei')::bigint AS ends
        FROM classes c JOIN teacher_availability a ON a.teacher_id=c.teacher_id AND a.available_date=c.class_date AND a.slot_type=c.slot_type
        WHERE c.course_id=$1 AND c.class_date=$2 AND c.slot_type=$3 AND NOT c.is_booked
        AND NOT EXISTS(SELECT 1 FROM classes busy WHERE busy.teacher_id=c.teacher_id AND busy.class_date=c.class_date AND busy.slot_type=c.slot_type AND busy.is_booked)
        FOR UPDATE OF c`,[courseId,chosen.date,chosen.type]);
      if(!c || Number(c.starts)<=head.timestamp+30) throw new HttpError(409,'時段已無法預約');
      if((await client.query(`SELECT 1 FROM bookings WHERE student_id=$1 AND archived_at IS NULL AND scheduled_date=$2 AND slot_type=$3 AND status IN ('confirmed','disputed','completed')
        UNION ALL SELECT 1 FROM chain_payments WHERE student_id=$1 AND scheduled_date=$2 AND slot_type=$3 AND status IN ('quoted','funded','disputed','released') LIMIT 1`,
        [userId,chosen.date,chosen.type])).rowCount) throw new HttpError(409,'此時段已有預約或待付款紀錄');
      const paymentId='0x'+randomBytes(32).toString('hex');
      const q={paymentId,slotKey:solidityPackedKeccak256(['uint256','string'],[ref.teacher_id,chosen.key]),student:getAddress(student.verified_wallet_address),teacher:getAddress(teacher.verified_wallet_address),amount:parseUnits(String(course.price),18).toString(),startsAt:String(c.starts),endsAt:String(c.ends),deadline:String(Math.min(head.timestamp+600,Number(c.starts)-1))};
      const signature=await signer.signTypedData(domain,protocol.types,q);
      signal?.throwIfAborted();
      const {rows:[p]}=await client.query(`INSERT INTO chain_payments(payment_id,student_id,teacher_id,course_id,class_id,scheduled_date,slot_type,course_title,teacher_name,student_name,price,chain_id,token_address,escrow_address,quote,signature,created_block,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,to_timestamp($18)) RETURNING *`,
        [paymentId,userId,ref.teacher_id,courseId,c.class_id,chosen.date,chosen.type,course.title,teacher.username,student.username,course.price,chainId,tokenAddress,escrowAddress,q,signature,head.number,q.deadline]);
      await client.query('UPDATE classes SET is_booked=TRUE WHERE class_id=$1',[c.class_id]);
      signal?.throwIfAborted();
      return dto(p,userId);
    });
  }
  return {config,ready,quote,sync,reconcile,provider,history,matchesPayment};
}

function backgroundRefresh(run) {
  const jobs = new Map();
  return (userId, force = false) => {
    const previous = jobs.get(userId);
    if (previous?.running && (!force || previous.force)) return previous;
    if (!force && Date.now() < (previous?.retryAt ?? 0)) return previous;
    clearTimeout(previous?.expiry);

    const job = { state: previous?.state ?? null, error: previous?.error ?? null, running: true, force };
    jobs.set(userId, job);
    // A forced pass can follow a limited poll, but both must not run for the same account at once.
    job.finished = Promise.resolve(previous?.running ? previous.finished : undefined)
      .then(() => run(userId, force))
      .then(state => {
        job.state = state;
        job.error = null;
      }, error => {
        job.error = error instanceof HttpError ? error.message : '目前無法同步鏈上資料';
      })
      .finally(() => {
        job.running = false;
        job.retryAt = Date.now() + 15_000;
        if (jobs.get(userId) === job) {
          job.expiry = setTimeout(() => jobs.delete(userId), 120_000).unref();
        }
      });
    return job;
  };
}

function installChainRoutes(app,db,chain) {
  const enabled=()=>{if(!chain) throw new HttpError(503,'SKILL 交易尚未啟用，請先部署託管合約並設定後端');};
  const refreshPayments = chain ? backgroundRefresh((userId, force) => chain.reconcile(db, userId, { force })) : null;
  const refreshTransactions = chain ? backgroundRefresh(async userId => {
    await chain.ready();
    return chain.history.syncWallet(db, userId);
  }) : null;

  app.get('/api/chain/transactions',async(req,res)=>{
    const userId = req.user.user_id;
    const transactions = await historyForUser(db, userId);
    const refresh = refreshTransactions?.(userId);
    res.json({ transactions, syncError: refresh?.error ?? null, syncState: refresh?.state ?? null });
  });
  app.post('/api/chain/transactions/sync',async(req,res)=>{enabled();await chain.ready();res.json(await chain.history.backup(db,req.body?.txHash,req.user.user_id));});
  app.post('/api/chain/quotes',async(req,res)=>{
    enabled();
    const request=new AbortController();
    const abort=()=>request.abort();
    res.once('close',abort);
    if(res.destroyed) abort();
    try {
      const payment=await chain.quote(db,req.user.user_id,req.body||{},request.signal);
      if(!request.signal.aborted) res.status(201).json(payment);
    } catch(error) {
      if(!request.signal.aborted) throw error;
    } finally {res.off('close',abort);}
  });
  async function paymentList(userId, refresh) {
    const {rows}=await db.query('SELECT * FROM chain_payments WHERE student_id=$1 OR teacher_id=$1 ORDER BY created_at DESC',[userId]);
    const syncErrors = refresh?.error ? [refresh.error] : refresh?.state ?? [];
    // Quote/signature are public authorizations bound to the student's wallet, never secret keys.
    return {payments:rows.map(p=>({paymentId:p.payment_id,courseTitle:p.course_title,amount:String(p.price),status:p.status,
      role:String(p.student_id)===String(userId)?'student':'teacher',quote:p.quote,signature:p.signature,
      chainId:Number(p.chain_id),tokenAddress:p.token_address,escrowAddress:p.escrow_address,expiresAt:p.expires_at,txHash:p.last_tx_hash,
      canOperate:chain?.matchesPayment(p) ?? false,
      teacherName:p.teacher_name,studentName:p.student_name,disputeReason:p.dispute_reason||'',explorer:Number(p.chain_id)===SEPOLIA_CHAIN_ID?explorer:''})),syncErrors};
  }
  app.get('/api/chain/payments',async(req,res)=>{
    const userId=req.user.user_id;
    res.json(await paymentList(userId,refreshPayments?.(userId)));
  });
  app.post('/api/chain/payments/sync',async(req,res)=>{
    enabled();
    const userId=req.user.user_id;
    const refresh=refreshPayments(userId,true);
    await refresh.finished;
    res.json(await paymentList(userId,refresh));
  });
  app.post('/api/chain/payments/:id/sync',async(req,res)=>{enabled();res.json(await chain.sync(db,req.params.id,req.user.user_id));});
  app.post('/api/chain/payments/:id/review',async(req,res)=>{
    enabled(); await chain.sync(db,req.params.id,req.user.user_id);
    if(!Number.isInteger(req.body?.rating)||req.body.rating<1||req.body.rating>5||typeof(req.body.review||'')!=='string'||(req.body.review||'').length>3000) throw new HttpError(400,'評分須為 1 至 5，評語最多 3000 字');
    await transaction(db,async client=>{
      const {rows:[participants]}=await client.query('SELECT student_id,teacher_id FROM chain_payments WHERE payment_id=$1',[req.params.id]);
      await client.query('SELECT user_id FROM users WHERE user_id=ANY($1::bigint[]) ORDER BY user_id FOR UPDATE',[[participants.student_id,participants.teacher_id]]);
      const {rows:[b]}=await client.query("SELECT * FROM bookings WHERE chain_payment_id=$1 AND student_id=$2 AND status='completed' FOR UPDATE",[reference(req.params.id),req.user.user_id]);
      if(!b) throw new HttpError(409,'只有已完課的學生能留下評價');
      await client.query(`INSERT INTO reviews(booking_id,sender_id,receiver_id,reviewer_role,rating_stars,comment) VALUES($1,$2,$3,'student_to_teacher',$4,$5)
        ON CONFLICT(booking_id,sender_id) DO UPDATE SET rating_stars=$4,comment=$5`,[b.booking_id,b.student_id,b.teacher_id,req.body.rating,req.body.review||'']);
    });
    res.json({success:true});
  });
  app.post('/api/chain/payments/:id/reason',async(req,res)=>{
    enabled();await chain.sync(db,req.params.id,req.user.user_id);
    if(typeof req.body?.reason!=='string'||!req.body.reason.trim()||req.body.reason.length>3000) throw new HttpError(400,'請填寫最多 3000 字的爭議原因');
    const result=await db.query("UPDATE chain_payments SET dispute_reason=$1 WHERE payment_id=$2 AND student_id=$3 AND status='disputed' RETURNING payment_id",[req.body.reason.trim(),reference(req.params.id),req.user.user_id]);
    if(!result.rowCount) throw new HttpError(409,'鏈上爭議尚未確認或無權操作');
    res.json({success:true});
  });
}
module.exports={createChainService,installChainRoutes};
