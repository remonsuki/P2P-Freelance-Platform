const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FetchRequest, Wallet } = require('ethers');
const { walletNetwork } = require('../walletNetwork');
const { createChainService } = require('../chain');
const { createStarterFunds } = require('../starterFunds');
const { sepoliaPaymentRpc } = require('./helpers/sepoliaPaymentRpc');

const remote = 'https://ethereum-sepolia-rpc.publicnode.com';

function chainSettings(fixture) {
  return {
    CHAIN_ENABLED: 'true', CHAIN_RPC_URL: remote,
    CHAIN_QUOTE_PRIVATE_KEY: fixture.signer.privateKey,
    SKILL_TOKEN_ADDRESS: fixture.tokenAddress, SKILL_ESCROW_ADDRESS: fixture.escrowAddress,
  };
}

test('wallet metadata uses Sepolia, native ETH, and the configured public RPC', () => {
  const network = walletNetwork({ CHAIN_WALLET_RPC_URL: remote });
  assert.equal(network.chainId, '0xaa36a7');
  assert.equal(network.chainName, 'Sepolia');
  assert.deepEqual(network.rpcUrls, [remote + '/']);
  assert.deepEqual(network.nativeCurrency, { name: 'Ether', symbol: 'ETH', decimals: 18 });
  assert.deepEqual(network.blockExplorerUrls, ['https://sepolia.etherscan.io']);
});

test('backend RPC credentials are never reused as public wallet settings', () => {
  for (const url of ['https://rpc.provider.com/private-api-key', 'https://name:secret@rpc.provider.com', 'https://rpc.provider.com/?key=secret']) {
    const network = walletNetwork({ CHAIN_RPC_URL: url });
    assert.deepEqual(network.rpcUrls, []);
    assert.equal(JSON.stringify(network).includes('secret'), false);
  }
});

test('wallet metadata rejects embedded credentials and local RPC endpoints', () => {
  assert.throws(() => walletNetwork({ CHAIN_WALLET_RPC_URL: 'https://user:secret@rpc.provider.com' }), /無帳密/);
  for (const url of ['http://localhost:8545', 'https://127.0.0.1:8545', 'https://[::1]:8545', 'https://chain.local']) {
    assert.throws(() => walletNetwork({ CHAIN_WALLET_RPC_URL: url }), /CHAIN_WALLET_RPC_URL/);
  }
});

test('payments and starter grants reject a non-Sepolia chain ID before using RPC', () => {
  for (const chainId of ['1', '1337', '31337']) {
    assert.throws(() => createChainService({ CHAIN_ENABLED: 'true', CHAIN_ID: chainId }), /Sepolia/);
    assert.throws(() => createStarterFunds({ STARTER_FUNDS_ENABLED: 'true', CHAIN_ID: chainId }), /Sepolia/);
  }
});

test('a remote RPC reporting the wrong network never reaches contract checks', async () => {
  let checkedContract = false;
  const provider = {
    async getNetwork() { return { chainId: 1n }; },
    async getCode() { checkedContract = true; return '0x01'; },
  };
  const chain = createChainService(chainSettings(sepoliaPaymentRpc()), { provider });
  await assert.rejects(() => chain.ready(), { status: 503, message: /RPC 未連到 Ethereum Sepolia/ });
  assert.equal(checkedContract, false);
});

test('a Sepolia RPC that rejects batches still enables the chain service', { timeout: 5_000 }, async t => {
  const fixture = sepoliaPaymentRpc();
  const originalGetUrl = new FetchRequest(remote).getUrlFunc;
  t.after(() => FetchRequest.registerGetUrl(originalGetUrl));
  FetchRequest.registerGetUrl(async request => {
    const payload = JSON.parse(Buffer.from(request.body).toString('utf8'));
    let reply;
    if (Array.isArray(payload)) {
      reply = { id: null, error: { code: -32600, message: 'Batch requests are disabled' } };
    } else {
      const { id, method, params } = payload;
      if (method === 'eth_chainId') reply = { id, result: '0xaa36a7' };
      if (method === 'eth_getCode') reply = { id, result: await fixture.provider.getCode(params[0]) };
      if (method === 'eth_call') reply = { id, result: await fixture.provider.call({ ...params[0], blockTag: params[1] }) };
    }
    return { statusCode: 200, statusMessage: 'OK', headers: { 'content-type': 'application/json' },
      body: Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...reply })) };
  });
  const chain = createChainService(chainSettings(fixture));
  t.after(() => chain.provider.destroy());
  await chain.ready();
  assert.equal(chain.config().enabled, true);
});

test('readiness safely distinguishes RPC outages, missing deployments and quote signer mismatches', async () => {
  const fixture = sepoliaPaymentRpc();
  const settings = chainSettings(fixture);
  const getCode = fixture.provider.getCode;
  let attempts = 0;
  fixture.provider.getCode = async () => {
    attempts++;
    throw Object.assign(new Error('private RPC details'), { code: 'ECONNRESET' });
  };
  const chain = createChainService(settings, { provider: fixture.provider });
  await assert.rejects(() => chain.ready(), { status: 503, message: '目前無法連線至鏈上 RPC，請稍後重試' });
  assert.equal(attempts, 2);

  fixture.provider.getCode = async address => address === fixture.escrowAddress ? '0x' : getCode(address);
  await assert.rejects(() => chain.ready(), { status: 503, message: /找不到託管合約/ });
  fixture.provider.getCode = getCode;
  await chain.ready();

  const differentSigner = createChainService({ ...settings, CHAIN_QUOTE_PRIVATE_KEY: Wallet.createRandom().privateKey }, { provider: fixture.provider });
  await assert.rejects(() => differentSigner.ready(), { status: 503, message: /後端報價簽章.*不符/ });
});
