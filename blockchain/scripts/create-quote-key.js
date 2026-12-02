const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { Wallet } = require('ethers');

const keyName = 'CHAIN_QUOTE_PRIVATE_KEY';
const blankKey = /^[ \t]*(?:export[ \t]+)?CHAIN_QUOTE_PRIVATE_KEY[ \t]*=[ \t]*(?:""|''|``)?[ \t]*(?:#[^\r\n]*)?(?=\r?$)/m;

function readEnvText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

function ensureQuoteKey(backendDir = path.resolve(__dirname, '../../yunbarter-backend')) {
  const target = path.join(backendDir, '.env');
  const lockFile = target + '.quote-key.lock';
  const temporaryFile = target + '.quote-key.tmp';
  const lock = fs.openSync(lockFile, 'wx', 0o600);
  let temporaryCreated = false;

  try {
    const text = readEnvText(target);
    const main = parseEnv(text);
    const override = process.env[keyName]
      ?? parseEnv(readEnvText(path.join(backendDir, '.env.chain.local')))[keyName]
      ?? parseEnv(readEnvText(path.join(backendDir, '.env.starter.local')))[keyName];
    const existing = override ?? main[keyName];
    if (existing) return { address: new Wallet(existing).address, created: false };
    if (override !== undefined) throw Object.assign(new Error(), { code: 'EMPTY_QUOTE_KEY_OVERRIDE' });

    const wallet = Wallet.createRandom();
    const entry = `${keyName}=${wallet.privateKey}`;
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    const updated = Object.hasOwn(main, keyName)
      ? text.replace(blankKey, entry)
      : text + (text && !text.endsWith('\n') ? newline : '') + entry + newline;
    if (parseEnv(updated)[keyName] !== wallet.privateKey) {
      throw Object.assign(new Error(), { code: 'QUOTE_KEY_ASSIGNMENT_NOT_UPDATED' });
    }

    const temporary = fs.openSync(temporaryFile, 'wx', 0o600);
    temporaryCreated = true;
    try {
      fs.writeFileSync(temporary, updated);
    } finally {
      fs.closeSync(temporary);
    }
    if (readEnvText(target) !== text) throw Object.assign(new Error(), { code: 'ENV_CHANGED' });
    fs.renameSync(temporaryFile, target);
    temporaryCreated = false;
    return { address: wallet.address, created: true };
  } finally {
    try {
      if (temporaryCreated) fs.unlinkSync(temporaryFile);
    } finally {
      fs.closeSync(lock);
      fs.unlinkSync(lockFile);
    }
  }
}

if (require.main === module) {
  try {
    const { address, created } = ensureQuoteKey();
    console.log(created ? '報價簽章金鑰已寫入 yunbarter-backend/.env' : '使用現有的報價簽章金鑰');
    console.log(`QUOTE_SIGNER_ADDRESS=${address}`);
  } catch (error) {
    console.error('無法設定報價簽章金鑰', error.code || error.name);
    process.exitCode = 1;
  }
}

module.exports = { ensureQuoteKey };
