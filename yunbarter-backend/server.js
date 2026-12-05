const { existsSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const pool = require('./db');
const { transaction, assertConfigured } = require('./db');
const { createAuth } = require('./auth');
const { hashPassword, verifyPassword } = require('./passwords');
const { installMarketplace, courseCards, HttpError } = require('./marketplace');
const { createChainService, installChainRoutes } = require('./chain');
const { createWalletBinding } = require('./walletBinding');
const { createStarterFunds } = require('./starterFunds');
const { COURSE_CATEGORIES, createCourseDraftGenerator } = require('./courseDraft');
const { getCoursePricingOptions, normalizeSuggestedPrice } = require('./coursePricing');

// A missing account still performs the same password derivation as a failed login.
const DUMMY_HASH = `scrypt$131072$8$1$${'0'.repeat(32)}$${'0'.repeat(128)}`;
const COURSE_STYLES = new Set(['幽默風趣', '熱血推銷', '專業嚴謹']);

function text(value, name, maxLength, required = true) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || (required && !value.trim()) || value.trim().length > maxLength) {
    throw new HttpError(400, `${name}格式不正確`);
  }
  return value.trim();
}

function configuredChain() {
  try { return createChainService(); }
  catch {
    console.error('SKILL 託管交易未啟用，請核對 Sepolia 網路、RPC、合約和報價設定。');
    return null;
  }
}

function createApp({ db = pool, allowedOrigins, secureCookies = process.env.NODE_ENV === 'production',
  chain = configuredChain(),
  generateCourseDraft = createCourseDraftGenerator(),
  queueStarterFunds = process.env.YUNBARTER_QUEUE_STARTER_FUNDS !== 'false',
  sessionHours = Number(process.env.SESSION_TTL_HOURS || 168),
  frontendDir } = {}) {
  if (!Number.isFinite(sessionHours) || sessionHours <= 0 || sessionHours > 720) throw new Error('SESSION_TTL_HOURS 必須介於 0 與 720 之間');
  const origins = new Set(allowedOrigins || (process.env.FRONTEND_ORIGINS
    || 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((origin) => origin.trim()).filter(Boolean));
  if (frontendDir && !secureCookies && !allowedOrigins) {
    const port = process.env.PORT || 5000;
    origins.add(`http://localhost:${port}`);
    origins.add(`http://127.0.0.1:${port}`);
  }
  const app = express();
  const auth = createAuth(db, { secureCookies, sessionHours });
  const walletBinding = createWalletBinding(db, {secureCookies});
  app.disable('x-powered-by');
  app.use(cors({ origin: (origin, callback) => callback(null, !origin || origins.has(origin)), credentials: true }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Credentials are accepted only from the configured frontend origins.
    if (req.headers.origin && !origins.has(req.headers.origin)) return res.status(403).json({ error: '不允許的請求來源' });
    return next();
  });
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', async (req, res) => {
    await db.query('SELECT 1');
    res.json({ status: 'ok', database: 'postgresql' });
  });

  app.post('/api/auth/register/wallet-challenge',walletBinding.registrationChallenge);
  app.post('/api/auth/register', async (req, res) => {
    const body = req.body || {};
    const email = text(body.email, '電子郵件', 255).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, '電子郵件格式不正確');
    const userName = text(body.userName || email.split('@')[0], '名稱', 100);
    if (typeof body.password !== 'string' || body.password.length < 8 || Buffer.byteLength(body.password) > 1024) {
      throw new HttpError(400, '密碼至少需要 8 個字元，且不可超過 1024 bytes');
    }
    if (!body.walletProof) throw new HttpError(400,'建立帳號前請先連接 MetaMask 並完成錢包簽章');
    const passwordHash = await hashPassword(body.password);
    const user = await transaction(db, async (client) => {
      const walletAddress = await walletBinding.consumeRegistrationProof(client,req,email,body.walletProof);
      const { rows: [created] } = await client.query(
        'INSERT INTO users (email, password_hash, username,verified_wallet_address) VALUES ($1, $2, $3,$4) RETURNING user_id, username,verified_wallet_address',
        [email, passwordHash, userName,walletAddress],
      );
      if (queueStarterFunds) {
        await client.query('INSERT INTO starter_skill_grants (user_id, wallet_address) VALUES ($1, $2)',
          [created.user_id, created.verified_wallet_address]);
        await client.query('INSERT INTO starter_eth_grants (user_id) VALUES ($1)', [created.user_id]);
      }
      await auth.issueSession(req, res, created.user_id, client);
      return created;
    });
    walletBinding.clearRegistrationCookie(res);
    res.status(201).json({ success: true, userName: user.username, userId: Number(user.user_id),walletAddress:user.verified_wallet_address });
  });

  app.post('/api/auth/login', async (req, res) => {
    const body = req.body || {};
    const email = text(body.email, '電子郵件', 255).toLowerCase();
    if (typeof body.password !== 'string' || !body.password.length || Buffer.byteLength(body.password) > 1024) {
      throw new HttpError(400, '密碼格式不正確');
    }
    const { rows: [user] } = await db.query('SELECT user_id, username, password_hash FROM users WHERE email = $1', [email]);
    const valid = await verifyPassword(body.password, user?.password_hash || DUMMY_HASH);
    if (!user || !valid) throw new HttpError(401, '電子郵件或密碼錯誤！');
    await transaction(db, (client) => auth.issueSession(req, res, user.user_id, client));
    res.json({ success: true, userName: user.username, userId: Number(user.user_id) });
  });

  app.post('/api/auth/logout', auth.logout);

  app.get('/api/chain/config', async (req, res) => {
    if (!chain) return res.json({enabled:false,message:'SKILL 託管交易尚未啟用'});
    try { await chain.ready(); res.json(chain.config()); }
    catch (error) {
      const message = error instanceof HttpError ? error.message : 'SKILL 託管交易暫時無法使用，請檢查後端鏈上設定';
      res.json({ enabled: false, message });
    }
  });

  let catalogReconciliation = null;
  let nextCatalogReconciliationAt = 0;
  app.get('/api/teachers', async (req, res) => {
    res.json(await courseCards(db));

    // Catalog reads use the latest database snapshot. Booking mutations recheck the chain.
    if (!chain || catalogReconciliation || Date.now() < nextCatalogReconciliationAt) return;
    catalogReconciliation = Promise.resolve()
      .then(() => chain.reconcile(db))
      .catch(error => console.error('課程時段鏈上同步失敗:', error.code || error.name))
      .finally(() => {
        nextCatalogReconciliationAt = Date.now() + 15_000;
        catalogReconciliation = null;
      });
  });

  // Everything below this point requires a database-backed session.
  app.use('/api', auth.requireUser);

  installMarketplace(app, db);
  walletBinding.installAccountRoutes(app);
  installChainRoutes(app, db, chain);

  app.get('/api/user/wallet', async (req, res) => {
    res.json({ userId: Number(req.user.user_id), userName: req.user.username,
      walletAddress: req.user.verified_wallet_address, verifiedWalletAddress:req.user.verified_wallet_address });
  });

  app.post('/api/user/wallet/sync', async (req, res) => {
    const walletAddress = req.body?.walletAddress;
    if (typeof walletAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) throw new HttpError(400, '錢包地址格式不正確');
    if (!req.user.verified_wallet_address) throw new HttpError(409,'請先簽章綁定錢包');
    if (walletAddress.toLowerCase()!==req.user.verified_wallet_address) throw new HttpError(409,'此帳號只能使用原本綁定的錢包，無法更換');
    res.json({ success: true, walletAddress: req.user.verified_wallet_address });
  });

  app.post(['/api/wallet/deposit','/api/wallet/withdraw'], () => {
    throw new HttpError(410,'平台點數儲值與提領已停用，請使用 MetaMask 進行 SKILL 鏈上交易');
  });

  app.post('/api/ai/generate', async (req, res) => {
    const body = req.body || {};
    const skill = text(body.skill, '技能名稱', 200);
    const categoryHint = text(body.category, '課程類別', 50, false);
    const description = text(body.description, '課程說明', 10000, false) || '';
    const style = COURSE_STYLES.has(body.style) ? body.style : '專業嚴謹';
    const pricingOptions = await getCoursePricingOptions(db, { categories: COURSE_CATEGORIES, skill });
    const draft = await generateCourseDraft({ skill, categoryHint, style, description, pricing: pricingOptions });
    const pricing = pricingOptions.byCategory[draft.category] || pricingOptions.catalog;
    res.json({ ...draft, price: normalizeSuggestedPrice(draft.price, pricing), pricing });
  });

  const notFound = (req, res) => res.status(404).json({ error: '找不到此 API' });
  if (frontendDir) {
    app.use('/api', notFound);
    app.use(express.static(frontendDir, { index: false, redirect: false }));
    app.get('/{*page}', (req, res, next) => {
      if (path.extname(req.path) || !req.accepts('html')) return next();
      res.set('Cache-Control', 'no-cache');
      return res.sendFile(path.join(frontendDir, 'index.html'));
    });
  }
  app.use(notFound);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON 格式不正確' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '請求資料過大' });
    if (error.constraint === 'users_verified_wallet_unique') return res.status(409).json({error:'此錢包已綁定其他帳號，請使用原帳號登入'});
    if (error.code === '23505') return res.status(409).json({ error: '資料已存在，電子郵件、交易或授課時段不可重複，請重新整理' });
    if (error.constraint === 'users_wallet_binding_immutable') return res.status(409).json({error:'帳號已綁定錢包，無法更換或解除綁定'});
    if (error.code === '23514') return res.status(400).json({ error: '資料違反金額、狀態或時間限制' });
    if (error.code === '23503') return res.status(409).json({ error: '資料仍有其他紀錄使用，無法刪除或修改' });
    if (['22P02', '22003', '22007', '22008'].includes(error.code)) return res.status(400).json({ error: '資料格式或數值不正確' });
    console.error('API 執行失敗:', error.code || error.name);
    return res.status(500).json({ error: '伺服器暫時無法完成請求' });
  });
  return app;
}

async function start({ frontendDir } = {}) {
  if (frontendDir && !existsSync(path.join(frontendDir, 'index.html'))) {
    throw Object.assign(new Error('請先在專案根目錄執行 npm run build'), { code: 'FRONTEND_BUILD_MISSING' });
  }
  assertConfigured();
  await pool.query('SELECT token_hash FROM user_sessions LIMIT 0');
  await pool.query('SELECT course_id FROM courses LIMIT 0');
  await pool.query('SELECT chain_payment_id FROM bookings LIMIT 0');
  await pool.query('SELECT challenge_id FROM registration_wallet_challenges LIMIT 0');
  await pool.query('SELECT tx_hash FROM chain_transaction_records LIMIT 0');
  await pool.query('SELECT user_id FROM starter_skill_grants LIMIT 0');
  await pool.query('SELECT user_id FROM starter_eth_grants LIMIT 0');
  let starterFunds;
  try {
    starterFunds = createStarterFunds();
  } catch (error) {
    console.error('起始資金發放未啟用:', error.code || error.message);
  }
  const port = Number(process.env.PORT || 5000);
  const host = process.env.YUNBARTER_LISTEN_HOST;
  const server = createApp({ frontendDir }).listen(port, host, () => {
    const service = frontendDir ? 'YunBarter' : 'YunBarter API';
    console.log(`${service} 已連線 PostgreSQL：http://localhost:${server.address().port}`);
  });
  let grantTimer;
  let grantInProgress;
  function processStarterGrant() {
    if (grantInProgress) return;
    grantInProgress = starterFunds.processNext(pool)
      .catch(error => console.error('新帳號起始資金發放暫緩:', error.code || error.name))
      .finally(() => { grantInProgress = undefined; });
  }
  if (starterFunds) {
    server.once('listening', () => {
      processStarterGrant();
      grantTimer = setInterval(processStarterGrant, 15_000);
      grantTimer.unref();
    });
    server.once('close', () => {
      clearInterval(grantTimer);
      void Promise.resolve(grantInProgress).finally(() => starterFunds.close());
    });
  }
  server.on('error', async (error) => {
    console.error('後端啟動失敗:', error.code);
    await pool.end();
    process.exitCode = 1;
  });
  return server;
}

if (require.main === module) {
  const frontendDir = process.argv.includes('--serve-frontend')
    ? path.join(__dirname, '../yunbarter-app/dist')
    : undefined;
  start({ frontendDir }).catch(async (error) => {
    if (error.code === 'FRONTEND_BUILD_MISSING') console.error(error.message);
    else console.error('後端啟動失敗，請確認 .env 並先執行 npm run db:migrate。', error.code || error.message);
    await pool.end();
    process.exitCode = 1;
  });
}

module.exports = { createApp, start };
