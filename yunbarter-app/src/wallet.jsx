
import { useId, useState } from 'react';
import { formatUnits } from 'ethers';

import {
  ArrowDownRight,
  ArrowRightLeft,
  ArrowUpRight,
  Eye,
  EyeOff,
  History,
  Minus,
  Wallet as WalletIcon,
  RefreshCw,
  SearchX,
  ShieldCheck,
  Info
} from 'lucide-react';

import ConnectWalletButton from './components/ConnectWalletButton';
import { useLiveData } from './hooks/useLiveData';
import { useWallet } from './hooks/useWallet';

import {
  fetchChainConfig,
  fetchChainTransactions,
  fetchWallet,
  verifyTransactionWallet
} from './services/api';

import {
  isSepoliaPaymentConfig,
  walletErrorMessage
} from './services/blockchain';

import './wallet.css';

/* ========================================
   交易類型名稱
   ======================================== */

const actions = {
  approve: '代幣授權',
  fund: '課程付款',
  cancel: '取消預約退款',
  complete: '完課撥款',
  dispute: '提出爭議',
  refund: '爭議退款',
  claim: '老師領款',
  deploy: '合約部署',
};

/* ===== 日期格式 ===== */

const dateFormat = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/* ===== 交易篩選選項 ===== */

const transactionFilters = [
  { value: 'all', label: '全部交易' },
  { value: 'incoming', label: '轉入' },
  { value: 'outgoing', label: '轉出' },
  { value: 'neutral', label: '其他' },
];

/* ========================================
   最近 30 天交易紀錄
   ======================================== */

async function fetchRecentTransactions() {
  const result = await fetchChainTransactions();

  const cutoff =
    Date.now() - 30 * 24 * 60 * 60 * 1000;

  return {
    ...result,
    transactions: result.transactions.filter(
      tx => Date.parse(tx.block_time) >= cutoff
    ),
  };
}

/* ========================================
   共用交易金額與方向計算
   保留原本 BigInt 淨額計算方式
   ======================================== */

function getTransactionAmount(transaction, wallet) {
  return transaction.token_transfers.reduce(
    (net, transfer) => {
      const value = BigInt(transfer.amountRaw);

      if (transfer.from.toLowerCase() === wallet) {
        net -= value;
      }

      if (transfer.to.toLowerCase() === wallet) {
        net += value;
      }

      return net;
    },
    0n
  );
}

function getTransactionDirection(amount) {
  if (amount > 0n) return 'incoming';
  if (amount < 0n) return 'outgoing';

  return 'neutral';
}

/* ========================================
   單筆交易紀錄
   ======================================== */

function WalletTransaction({ transaction, wallet }) {
  const amount = getTransactionAmount(
    transaction,
    wallet
  );

  const direction =
    getTransactionDirection(amount);

  const Icon =
    direction === 'incoming'
      ? ArrowDownRight
      : direction === 'outgoing'
        ? ArrowUpRight
        : Minus;

  const transferLabel =
    direction === 'incoming'
      ? 'SKILL 轉入'
      : direction === 'outgoing'
        ? 'SKILL 轉出'
        : 'SKILL 轉帳';

  const title =
    transaction.action === 'transfer'
      ? transferLabel
      : actions[transaction.action] || '合約交易';

  const [whole, fraction] = formatUnits(
    amount < 0n ? -amount : amount,
    18
  ).split('.');

  const displayAmount =
    amount === 0n
      ? '—'
      : `${amount > 0n ? '+' : '−'}${whole}.${fraction.padEnd(2, '0')} SKILL`;

  const status =
    transaction.status === 1
      ? '已確認'
      : '交易失敗';

  return (
    <li
      className="wallet-transaction"
      data-direction={direction}
    >
      {/* 交易方向圖示 */}

      <span className="wallet-transaction-icon">
        <Icon size={20} aria-hidden="true" />
      </span>

      {/* 交易名稱與日期 */}

      <div className="wallet-transaction-summary">
        <strong>{title}</strong>

        <div className="wallet-transaction-meta">
          <time dateTime={transaction.block_time}>
            {dateFormat.format(
              new Date(transaction.block_time)
            )}
          </time>

          <span aria-hidden="true">·</span>

          <span
            className={`wallet-tx-status ${
              transaction.status === 1
                ? 'is-confirmed'
                : 'is-failed'
            }`}
          >
            {status}
          </span>
        </div>
      </div>

      {/* SKILL 金額 */}

      <div className="wallet-transaction-value">
        <strong className="wallet-transaction-amount">
          {displayAmount}
        </strong>

        {direction === 'neutral' && (
          <span className="wallet-neutral-hint">
            無 SKILL 淨變動
          </span>
        )}
      </div>
    </li>
  );
}

/* ========================================
   錢包頁面
   ======================================== */

export default function Wallet({ showNotification }) {
  const {
    address,
    signer,
    isConnected,
    isConnecting,
    chainBalance,
    balanceError,
    refreshChainBalance,
    connectWallet
  } = useWallet();

  const {
    data: config,
    error: configError,
    loading: configLoading,
    refresh: refreshConfig
  } = useLiveData(fetchChainConfig);

  const {
    data: account,
    error: accountError,
    refresh: refreshAccount
  } = useLiveData(fetchWallet);

  const {
    data,
    loading,
    error,
    refresh
  } = useLiveData(fetchRecentTransactions);

  const [refreshing, setRefreshing] =
    useState(false);

  const [binding, setBinding] =
    useState(false);

  const [revealedWallet, setRevealedWallet] =
    useState(null);

  /* ===== Step 6.5.2：交易篩選 ===== */

  const [transactionFilter, setTransactionFilter] =
    useState('all');

  const addressId = useId();

  const wallet = account?.verifiedWalletAddress;

  const normalizedWallet =
    wallet?.toLowerCase();

  const paymentNetwork =
    !configError && isSepoliaPaymentConfig(config)
      ? config
      : undefined;

  const networkError = configError ||
    (!configLoading && !paymentNetwork
      ? config?.message || 'Sepolia 交易尚未就緒'
      : '');
  const summaryError = networkError || balanceError;
  const availableBalance = paymentNetwork ? chainBalance : null;

  const showAddress =
    Boolean(wallet && revealedWallet === wallet);

  const addressAction =
    showAddress
      ? '隱藏綁定地址'
      : '顯示綁定地址';

  const transactions =
    data?.transactions ?? [];

  const historyLoading =
    loading || (!account && !accountError);

  const historyError =
    error ||
    data?.syncError ||
    (!account && accountError);

  const syncPending =
    data?.syncState?.complete === false;

  /* ========================================
     前端交易篩選與筆數統計
     不重新呼叫 API，不修改資料庫
     ======================================== */

  const transactionCounts = {
    all: transactions.length,
    incoming: 0,
    outgoing: 0,
    neutral: 0
  };

  const categorizedTransactions =
    transactions.map(transaction => {
      const amount = getTransactionAmount(
        transaction,
        normalizedWallet
      );

      const direction =
        getTransactionDirection(amount);

      transactionCounts[direction] += 1;

      return {
        transaction,
        direction
      };
    });

  const filteredTransactions =
    categorizedTransactions
      .filter(item =>
        transactionFilter === 'all' ||
        item.direction === transactionFilter
      )
      .map(item => item.transaction);

  /* ========================================
     原本的錢包綁定與授權邏輯
     ======================================== */

  async function authorizeWallet() {
    if (binding || isConnecting) return;

    setBinding(true);

    try {
      const { signer: walletSigner } =
        await connectWallet({
          reauthorize: Boolean(wallet),
          paymentNetwork
        });

      if (wallet) {
        showNotification(
          'success',
          '錢包授權已更新',
          '已確認原本綁定錢包的網站授權，現在可以重新操作預約。'
        );
      } else {
        await verifyTransactionWallet(walletSigner);

        await refreshAccount();

        showNotification(
          'success',
          '已綁定錢包',
          '此地址將用於付款與收款。'
        );
      }
    } catch (err) {
      showNotification(
        'error',
        wallet
          ? '錢包授權尚未完成'
          : '錢包綁定未完成',
        walletErrorMessage(err)
      );
    } finally {
      setBinding(false);
    }
  }

  /* ========================================
     原本的餘額與交易更新邏輯
     ======================================== */

  async function reload() {
    if (refreshing) return;

    setRefreshing(true);

    try {
      await Promise.all([
        refresh(),
        signer && address
          ? refreshChainBalance(signer, address, refreshConfig)
          : refreshConfig()
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <main className="wallet-page">
      <div className="wallet-content">

        {/* ===== 頁面標題 ===== */}

        <header className="wallet-page-header">
          <div>
            <p className="wallet-eyebrow">
              YUNBARTER / WALLET
            </p>

            <h1 id="wallet-title">
              我的鏈上錢包
            </h1>

            <p className="wallet-page-description">
              管理你的 SKILL 資產、錢包連線與鏈上交易。
            </p>
          </div>

          <span
            className={`wallet-connection-status ${
              isConnected ? 'is-connected' : ''
            }`}
            role="status"
          >
            <span
              className="wallet-status-dot"
              aria-hidden="true"
            />

            {isConnected
              ? '錢包已連線'
              : '錢包尚未連線'}
          </span>
        </header>

        {/* =====================================
            上方資產與錢包管理
            ===================================== */}

        <div className="wallet-top-grid">

          {/* ===== 鏈上資產總覽 ===== */}

          <section
            className="wallet-summary-card"
            aria-labelledby="wallet-summary-title"
          >
            <div className="wallet-summary-header">

              <div className="wallet-summary-heading">
                <span className="wallet-summary-icon">
                  <WalletIcon
                    size={21}
                    aria-hidden="true"
                  />
                </span>

                <h2 id="wallet-summary-title">
                  鏈上資產總覽
                </h2>
              </div>

              <span className="wallet-network-pill" role="status">
                {paymentNetwork
                  ? 'Sepolia 測試網'
                  : configLoading ? '正在確認網路…' : '交易網路未就緒'}
              </span>

            </div>

            {/* ===== SKILL 可用餘額 ===== */}

            <div className="wallet-balance">

              <p>可用餘額</p>

              <div className="wallet-balance-line">
                <strong>
                  {isConnected
                    ? availableBalance ?? '—'
                    : '請連接錢包'}
                </strong>

                {isConnected && (
                  <span className="wallet-balance-unit">
                    SKILL
                  </span>
                )}
              </div>

              <span>
                {isConnected
                  ? 'YunBarter Skill Token'
                  : '連接 MetaMask 後即可查看即時餘額'}
              </span>

            </div>

            {/* ===== 網路或餘額讀取錯誤 ===== */}

            {summaryError && (
              <p
                role="alert"
                className="wallet-summary-error"
              >
                {summaryError}
              </p>
            )}

            {/* ===== 更新餘額 ===== */}

            <div className="wallet-summary-footer">

              <span>
                <ShieldCheck
                  size={14}
                  aria-hidden="true"
                />
                餘額以鏈上讀取結果為準
              </span>

              <button
                type="button"
                className="wallet-refresh-button"
                disabled={refreshing}
                onClick={() => void reload()}
              >
                <RefreshCw
                  size={16}
                  className={
                    refreshing ? 'wallet-spinning' : ''
                  }
                  aria-hidden="true"
                />

                {refreshing
                  ? '同步中…'
                  : '更新餘額與交易'}
              </button>

            </div>
          </section>

          {/* =====================================
              錢包管理
              ===================================== */}

          <section
            className="wallet-card wallet-connect-card"
            aria-labelledby="wallet-connect-title"
          >
            <div className="wallet-card-heading">
              <h2 id="wallet-connect-title">
                錢包管理
              </h2>

              <p>
                管理 MetaMask 連線及會員帳號綁定。
              </p>
            </div>

            {/* ===== MetaMask 資訊 ===== */}

            <div className="wallet-provider">

              <span className="wallet-provider-icon">
                <WalletIcon
                  size={24}
                  aria-hidden="true"
                />
              </span>

              <div className="wallet-provider-info">
                <strong>MetaMask</strong>

                <span>
                  {paymentNetwork
                    ? 'Sepolia 測試網'
                    : '區塊鏈錢包'}
                </span>
              </div>

            </div>

            {/* ===== 錢包連線按鈕 ===== */}

            <div className="wallet-actions">

              <ConnectWalletButton
                showAddress={false}
                paymentNetwork={paymentNetwork}
                onError={message =>
                  showNotification(
                    'error',
                    '錢包連線',
                    message
                  )
                }
              />

            </div>

            {/* ===== 帳號綁定地址 ===== */}

            <div className="wallet-address">

              <div className="wallet-address-label">

                <span>帳號綁定地址</span>

                {wallet && (
                  <button
                    type="button"
                    className="wallet-eye-button"
                    aria-label={addressAction}
                    title={addressAction}
                    aria-expanded={showAddress}
                    aria-controls={addressId}
                    onClick={() =>
                      setRevealedWallet(
                        showAddress ? null : wallet
                      )
                    }
                  >
                    {showAddress ? (
                      <EyeOff
                        size={17}
                        aria-hidden="true"
                      />
                    ) : (
                      <Eye
                        size={17}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                )}

                {account && !wallet && (
                  <span className="wallet-unbound">
                    尚未綁定
                  </span>
                )}

              </div>

              {wallet && (
                <div
                  className="wallet-address-value"
                  id={addressId}
                  hidden={!showAddress}
                >
                  {showAddress && wallet}
                </div>
              )}

              <p className="wallet-address-hint">
                帳號綁定後無法任意更換，
                請確認使用正確的 MetaMask 錢包。
              </p>

              {accountError && (
                <p
                  role="alert"
                  className="wallet-message"
                >
                  暫時無法讀取綁定地址。
                </p>
              )}

            </div>

            {/* ===== 重新授權或首次綁定 ===== */}

            {account && (
              <button
                type="button"
                className="wallet-button wallet-authorize-button"
                disabled={binding || isConnecting}
                onClick={authorizeWallet}
              >
                {binding
                  ? '請回覆 MetaMask…'
                  : wallet
                    ? '重新授權綁定錢包'
                    : '綁定錢包（限一次）'}
              </button>
            )}

          </section>
        </div>

        {/* =====================================
            最近 30 天交易明細
            ===================================== */}

        <section
          className="wallet-card wallet-history-card"
          aria-labelledby="wallet-history-title"
        >

          {/* ===== 交易區域標題 ===== */}

          <div className="wallet-history-heading">

            <div className="wallet-history-title-group">

              <span className="wallet-history-icon">
                <History
                  size={21}
                  aria-hidden="true"
                />
              </span>

              <div>
                <h2 id="wallet-history-title">
                  交易明細
                </h2>

                <p>
                  查看 SKILL 付款、退款及其他鏈上紀錄
                </p>
              </div>

            </div>

            <span className="wallet-history-range">
              <ArrowRightLeft
                size={15}
                aria-hidden="true"
              />
              最近 30 天
            </span>

          </div>

          {/* ===== 未連接錢包時的查閱模式提示 ===== */}

          {!isConnected && account && wallet && (
            <div
              className="wallet-history-readonly"
              role="note"
            >
              <span className="wallet-history-readonly-icon">
                <Info
                  size={19}
                  aria-hidden="true"
                />
              </span>

              <div className="wallet-history-readonly-text">
                <strong>
                  目前為歷史紀錄查閱模式
                </strong>

                <p>
                  無須連接錢包即可查閱帳號的歷史交易。
                  若要查看即時餘額或進行鏈上交易，
                  請先連接錢包。
                </p>
              </div>
            </div>
          )}


          {/* ===== 交易篩選工具列 ===== */}

          {account && transactions.length > 0 && (
            <div className="wallet-history-toolbar">

              <div
                className="wallet-history-tabs"
                aria-label="交易方向篩選"
              >
                {transactionFilters.map(filter => (
                  <button
                    key={filter.value}
                    type="button"
                    className={`wallet-history-tab ${
                      transactionFilter === filter.value
                        ? 'is-active'
                        : ''
                    }`}
                    aria-pressed={
                      transactionFilter === filter.value
                    }
                    onClick={() =>
                      setTransactionFilter(filter.value)
                    }
                  >
                    {filter.label}

                    <span className="wallet-tab-count">
                      {transactionCounts[filter.value]}
                    </span>
                  </button>
                ))}
              </div>

              <span
                className="wallet-history-count"
                aria-live="polite"
              >
                顯示 {filteredTransactions.length}
                {' / '}
                共 {transactions.length} 筆
              </span>

            </div>
          )}

          {/* ===== 原本的錯誤與同步提示 ===== */}

          {historyError && (
            <p
              role="alert"
              className="wallet-message"
            >
              暫時無法更新交易明細，請稍後再試。
            </p>
          )}

          {historyLoading && (
            <p
              role="status"
              className="wallet-message"
            >
              正在讀取交易明細…
            </p>
          )}

          {syncPending &&
            !historyLoading &&
            !historyError && (
              <p
                role="status"
                className="wallet-message"
              >
                交易明細同步中…
              </p>
            )}

          {/* ===== 完全沒有交易紀錄 ===== */}

          {!historyLoading &&
            account &&
            !historyError &&
            !syncPending &&
            !transactions.length && (
              <div className="wallet-history-empty">

                <span className="wallet-empty-icon">
                  <History
                    size={29}
                    aria-hidden="true"
                  />
                </span>

                <strong>
                  最近沒有交易紀錄
                </strong>

                <p>
                  完成課程付款或其他鏈上操作後，
                  紀錄會顯示在這裡。
                </p>

              </div>
            )}

          {/* ===== 篩選後沒有符合的紀錄 ===== */}

          {!historyLoading &&
            account &&
            !historyError &&
            !syncPending &&
            transactions.length > 0 &&
            filteredTransactions.length === 0 && (
              <div className="wallet-history-empty">

                <span className="wallet-empty-icon">
                  <SearchX
                    size={29}
                    aria-hidden="true"
                  />
                </span>

                <strong>
                  沒有符合條件的交易紀錄
                </strong>

                <p>
                  請切換其他交易分類，
                  或查看全部交易。
                </p>

                <button
                  type="button"
                  className="wallet-clear-filter"
                  onClick={() =>
                    setTransactionFilter('all')
                  }
                >
                  查看全部交易
                </button>

              </div>
            )}

          {/* ===== 精簡版交易列表 ===== */}

          {account &&
            filteredTransactions.length > 0 && (
              <ul className="wallet-history-list">

                {filteredTransactions.map(transaction => (
                  <WalletTransaction
                    key={`${transaction.chain_id}:${transaction.tx_hash}`}
                    transaction={transaction}
                    wallet={normalizedWallet}
                  />
                ))}

              </ul>
            )}

        </section>

      </div>
    </main>
  );
}
