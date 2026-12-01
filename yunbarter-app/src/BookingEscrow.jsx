
import { ShieldCheck, LockKeyhole, Coins, Archive } from 'lucide-react';
import ChainPayments from './components/ChainPayments';
import { fetchBookings } from './services/api';
import { useLiveData } from './hooks/useLiveData';
import './BookingEscrow.css';

export default function BookingEscrow({ showNotification }) {
  const { data, error } = useLiveData(fetchBookings);
  const archived = (data || []).filter(b => b.archived);

  return (
    <main className="yb-escrow-page">
      <div className="yb-escrow-content">

        {/* ===== 合約託管主視覺 ===== */}
        <header className="yb-escrow-hero">
          <div className="yb-escrow-eyebrow">
            <ShieldCheck size={19} />
            YUNBARTER / ESCROW
          </div>

          <h1>預約與智能合約託管</h1>

          <p>
            安全管理你的課程預約、付款、撥款及退款紀錄。
            課程款項由智能合約保管，操作時請使用帳號綁定的 MetaMask 錢包。
          </p>

          <div className="yb-escrow-hero-tags">
            <span>
              <LockKeyhole size={15} />
              智能合約託管
            </span>

            <span>
              <Coins size={15} />
              SKILL 代幣
            </span>
          </div>
        </header>

        {/* ===== SKILL 鏈上交易 ===== */}
        <ChainPayments showNotification={showNotification} />

        {/* ===== 錯誤提示 ===== */}
        {error && (
          <p role="alert" className="yb-escrow-error">
            歷史預約載入失敗：{error}
          </p>
        )}

        {/* ===== 舊點數封存紀錄 ===== */}
        {!!archived.length && (
          <section className="yb-escrow-archive">
            <div className="yb-escrow-archive-heading">
              <Archive size={21} />
              <h2>舊點數交易封存紀錄</h2>
            </div>

            <p className="yb-escrow-description">
              以下為過去的 YTC 紀錄，保留供查閱，
              金額不代表鏈上 SKILL。
            </p>

            {archived.map(b => (
              <article
                key={b.id}
                className="yb-escrow-archive-card"
              >
                <strong>{b.courseTitle}</strong>
                <p>
                  {b.scheduledTime} · {b.amount} YTC · 已封存
                </p>
              </article>
            ))}
          </section>
        )}

      </div>
    </main>
  );
}
