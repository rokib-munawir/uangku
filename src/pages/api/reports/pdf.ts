import type { APIRoute } from 'astro';
import { db } from '../../../db';
import { users, transactions } from '../../../db/schema';
import { eq, desc } from 'drizzle-orm';
import { auth } from '../../../lib/auth';
import { verifyReportPdfToken, getCurrentMonthString, formatIDR } from '../../../lib/server/telegram';

const formatDateIndo = (dateStr: string) => {
  try {
    const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };
    return new Date(dateStr).toLocaleDateString('id-ID', options);
  } catch {
    return dateStr;
  }
};

const formatMonthIndo = (monthStr: string) => {
  try {
    const [y, m] = monthStr.split('-');
    const date = new Date(Number(y), Number(m) - 1, 1);
    return date.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
  } catch {
    return monthStr;
  }
};

export const GET: APIRoute = async (context) => {
  const url = new URL(context.request.url);
  const chatId = url.searchParams.get('chatId') || '';
  const month = url.searchParams.get('month') || getCurrentMonthString();
  const token = url.searchParams.get('token') || '';
  const autoPrint = url.searchParams.get('print') === 'true';

  let user: typeof users.$inferSelect | null = null;

  // 1. Try Token & ChatId Authentication
  if (chatId && token) {
    const isValidToken = verifyReportPdfToken(chatId, month, token);
    if (isValidToken) {
      const foundUsers = await db.select().from(users).where(eq(users.telegramChatId, chatId)).limit(1);
      if (foundUsers.length > 0) {
        user = foundUsers[0];
      }
    }
  }

  // 2. Try Web Session Authentication as fallback
  if (!user) {
    try {
      const session = await auth.api.getSession({
        headers: context.request.headers,
      });
      if (session?.user?.id) {
        const foundUsers = await db.select().from(users).where(eq(users.id, session.user.id)).limit(1);
        if (foundUsers.length > 0) {
          user = foundUsers[0];
        }
      }
    } catch {
      // Session check failed or non-browser request
    }
  }

  // 3. Unauthorized page
  if (!user) {
    const errorHtml = `
      <!DOCTYPE html>
      <html lang="id">
      <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Akses Laporan Ditolak - Uangku</title>
        <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700&display=swap" rel="stylesheet">
        <style>
          body {
            font-family: 'Plus Jakarta Sans', sans-serif;
            background: #F8FAFC;
            color: #1E293B;
            display: flex;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            margin: 0;
            padding: 20px;
          }
          .card {
            background: #FFFFFF;
            border: 1px solid #E2E8F0;
            border-radius: 20px;
            padding: 36px 30px;
            max-width: 440px;
            width: 100%;
            text-align: center;
            box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05);
          }
          .icon {
            font-size: 50px;
            margin-bottom: 16px;
          }
          h1 {
            font-size: 20px;
            font-weight: 700;
            margin: 0 0 10px;
            color: #0F172A;
          }
          p {
            font-size: 14px;
            color: #64748B;
            line-height: 1.6;
            margin: 0 0 24px;
          }
          .btn {
            display: inline-block;
            background: #6366F1;
            color: #FFFFFF;
            text-decoration: none;
            padding: 12px 24px;
            border-radius: 12px;
            font-weight: 600;
            font-size: 14px;
          }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="icon">🔒</div>
          <h1>Tautan Laporan Tidak Valid</h1>
          <p>Tautan laporan ini tidak valid atau telah kedaluwarsa. Silakan ketik perintah <b>/laporan</b> di Telegram Uangku Bot untuk mendapatkan tautan terbaru.</p>
          <a href="/login" class="btn">Buka Aplikasi Uangku</a>
        </div>
      </body>
      </html>
    `;
    return new Response(errorHtml, {
      status: 401,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }

  // 4. Fetch User's Transactions for the target month
  const allTx = await db
    .select()
    .from(transactions)
    .where(eq(transactions.userId, user.id))
    .orderBy(desc(transactions.tanggal), desc(transactions.id));

  const monthTx = allTx.filter((t) => t.tanggal.startsWith(month));

  const incomeTx = monthTx.filter((t) => t.tipe === 'pemasukan');
  const expenseTx = monthTx.filter((t) => t.tipe === 'pengeluaran');

  const totalIncome = incomeTx.reduce((sum, t) => sum + t.nominal, 0);
  const totalExpense = expenseTx.reduce((sum, t) => sum + t.nominal, 0);
  const netSavings = totalIncome - totalExpense;

  const isSurplus = netSavings > 0;
  const isDeficit = netSavings < 0;
  const statusLabel = isSurplus ? 'SURPLUS KEUANGAN' : isDeficit ? 'DEFISIT KEUANGAN' : 'SEIMBANG / IMPAS';
  const statusColor = isSurplus ? '#10B981' : isDeficit ? '#EF4444' : '#6366F1';
  const statusBg = isSurplus ? '#ECFDF5' : isDeficit ? '#FEF2F2' : '#EEF2FF';
  const statusBorder = isSurplus ? '#A7F3D0' : isDeficit ? '#FECACA' : '#C7D2FE';

  const savingsRate = totalIncome > 0 ? Math.round((netSavings / totalIncome) * 100) : 0;
  const expenseRatio = totalIncome > 0 ? Math.round((totalExpense / totalIncome) * 100) : 0;

  // Category statistics
  const categoryStatsMap: Record<string, { income: number; expense: number; count: number }> = {};
  for (const t of monthTx) {
    if (!categoryStatsMap[t.kategori]) {
      categoryStatsMap[t.kategori] = { income: 0, expense: 0, count: 0 };
    }
    categoryStatsMap[t.kategori].count += 1;
    if (t.tipe === 'pemasukan') {
      categoryStatsMap[t.kategori].income += t.nominal;
    } else {
      categoryStatsMap[t.kategori].expense += t.nominal;
    }
  }

  const categoryEntries = Object.entries(categoryStatsMap).sort((a, b) => b[1].expense - a[1].expense);

  const monthLabel = formatMonthIndo(month);
  const printDateStr = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  // Generate Category Bars HTML
  const categoryRowsHTML = categoryEntries
    .filter(([_, data]) => data.expense > 0 || data.income > 0)
    .map(([cat, data]) => {
      const pct = totalExpense > 0 && data.expense > 0 ? Math.round((data.expense / totalExpense) * 100) : 0;
      return `
        <div style="margin-bottom: 12px; page-break-inside: avoid;">
          <div style="display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; margin-bottom: 4px;">
            <span style="color: #334155;">${cat} <span style="font-size: 11px; font-weight: 500; color: #64748B;">(${data.count} transaksi)</span></span>
            <span style="color: #EF4444;">${formatIDR(data.expense)} ${pct > 0 ? `<span style="font-size: 11px; color: #64748B;">(${pct}%)</span>` : ''}</span>
          </div>
          <div style="width: 100%; height: 6px; background-color: #E2E8F0; border-radius: 9999px; overflow: hidden;">
            <div style="width: ${Math.min(pct || 4, 100)}%; height: 100%; background-color: #EF4444; border-radius: 9999px;"></div>
          </div>
        </div>
      `;
    })
    .join('');

  // Generate Table Rows HTML
  const tableRowsHTML = monthTx
    .map((t, idx) => `
      <tr style="border-bottom: 1px solid #F1F5F9; page-break-inside: avoid;">
        <td style="padding: 10px 8px; font-size: 11px; color: #64748B; text-align: center;">${idx + 1}</td>
        <td style="padding: 10px 8px; font-size: 11px; color: #1E293B; font-weight: 600; white-space: nowrap;">${formatDateIndo(t.tanggal)}</td>
        <td style="padding: 10px 8px; font-size: 11px; color: #334155;">
          <span style="display: inline-block; padding: 2px 8px; background: #F1F5F9; border-radius: 6px; font-weight: 500;">${t.kategori}</span>
        </td>
        <td style="padding: 10px 8px; font-size: 11px; color: #475569;">
          ${t.catatan || '-'}
          ${t.buktiPembayaran ? `<span style="display: inline-block; margin-left: 4px; font-size: 10px; color: #6366F1;" title="Ada bukti pembayaran">📷</span>` : ''}
        </td>
        <td style="padding: 10px 8px; font-size: 11px; font-weight: 700; text-align: center; color: ${t.tipe === 'pemasukan' ? '#10B981' : '#EF4444'};">
          ${t.tipe === 'pemasukan' ? 'Pemasukan' : 'Pengeluaran'}
        </td>
        <td style="padding: 10px 8px; font-size: 11px; font-weight: 700; text-align: right; white-space: nowrap; color: ${t.tipe === 'pemasukan' ? '#10B981' : '#EF4444'};">
          ${t.tipe === 'pemasukan' ? '+' : '-'} ${formatIDR(t.nominal)}
        </td>
      </tr>
    `)
    .join('');

  const html = `
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Laporan Keuangan Uangku - ${monthLabel} (${statusLabel})</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600&display=swap" rel="stylesheet">
      <style>
        @page {
          size: A4;
          margin: 12mm 15mm;
        }
        * {
          box-sizing: border-box;
          font-family: 'Plus Jakarta Sans', sans-serif;
        }
        body {
          background-color: #F8FAFC;
          color: #0F172A;
          margin: 0;
          padding: 24px 16px;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
        }
        .container {
          background-color: #FFFFFF;
          max-width: 840px;
          margin: 0 auto;
          border-radius: 20px;
          padding: 36px 40px;
          border: 1px solid #E2E8F0;
          box-shadow: 0 10px 30px -5px rgba(0, 0, 0, 0.05);
        }
        
        /* Floating Action Bar (hidden on print) */
        .action-bar {
          max-width: 840px;
          margin: 0 auto 16px auto;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
          padding: 12px 20px;
          background: #FFFFFF;
          border-radius: 14px;
          border: 1px solid #E2E8F0;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
        }
        .action-btn {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          background: #4F46E5;
          color: #FFFFFF;
          border: none;
          padding: 10px 20px;
          border-radius: 10px;
          font-weight: 600;
          font-size: 13px;
          cursor: pointer;
          transition: all 0.2s;
          text-decoration: none;
        }
        .action-btn:hover {
          background: #4338CA;
        }
        .action-btn.secondary {
          background: #F1F5F9;
          color: #334155;
        }
        .action-btn.secondary:hover {
          background: #E2E8F0;
        }

        /* Document Header */
        .doc-header {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          border-bottom: 2px solid #F1F5F9;
          padding-bottom: 24px;
          margin-bottom: 24px;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .brand-icon {
          width: 44px;
          height: 44px;
          border-radius: 12px;
          background: linear-gradient(135deg, #6366F1, #8B5CF6);
          color: white;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 22px;
          box-shadow: 0 4px 10px rgba(99, 102, 241, 0.3);
        }
        .brand-title {
          font-size: 24px;
          font-weight: 800;
          color: #0F172A;
          margin: 0;
          line-height: 1.2;
        }
        .brand-subtitle {
          font-size: 11px;
          font-weight: 700;
          color: #6366F1;
          letter-spacing: 1.5px;
          text-transform: uppercase;
          margin: 2px 0 0;
        }
        .doc-meta {
          text-align: right;
          font-size: 12px;
          color: #64748B;
          line-height: 1.6;
        }
        .doc-meta strong {
          color: #0F172A;
        }

        /* Status Banner: Surplus / Defisit */
        .status-banner {
          background-color: ${statusBg};
          border: 1.5px solid ${statusBorder};
          border-radius: 16px;
          padding: 20px 24px;
          margin-bottom: 24px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
        }
        .status-banner-left {
          display: flex;
          align-items: center;
          gap: 16px;
        }
        .status-icon-box {
          width: 48px;
          height: 48px;
          border-radius: 12px;
          background: ${statusColor};
          color: #FFFFFF;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 24px;
          flex-shrink: 0;
        }
        .status-badge-title {
          font-size: 12px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 1px;
          color: ${statusColor};
          margin-bottom: 4px;
        }
        .status-badge-heading {
          font-size: 20px;
          font-weight: 800;
          color: #0F172A;
          margin: 0;
        }
        .status-banner-desc {
          font-size: 12px;
          color: #475569;
          margin: 4px 0 0;
        }
        .status-amount-badge {
          text-align: right;
          flex-shrink: 0;
        }
        .status-amount-val {
          font-size: 22px;
          font-weight: 800;
          color: ${statusColor};
          font-family: 'JetBrains Mono', monospace;
        }

        /* Summary Grid */
        .summary-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 16px;
          margin-bottom: 28px;
        }
        .card {
          background-color: #F8FAFC;
          border: 1px solid #E2E8F0;
          border-radius: 14px;
          padding: 16px 20px;
        }
        .card-label {
          font-size: 11px;
          font-weight: 700;
          color: #64748B;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin-bottom: 6px;
        }
        .card-value {
          font-size: 18px;
          font-weight: 800;
          font-family: 'JetBrains Mono', monospace;
        }
        .val-income { color: #10B981; }
        .val-expense { color: #EF4444; }
        .val-balance { color: ${statusColor}; }

        /* Split Section: Analytics & Categories */
        .section-split {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 24px;
          margin-bottom: 30px;
        }
        .panel {
          border: 1px solid #E2E8F0;
          border-radius: 14px;
          padding: 20px;
          background: #FFFFFF;
        }
        .section-title {
          font-size: 14px;
          font-weight: 800;
          color: #0F172A;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin: 0 0 16px;
          padding-bottom: 8px;
          border-bottom: 1.5px solid #F1F5F9;
        }
        .analysis-text {
          font-size: 12.5px;
          color: #475569;
          line-height: 1.7;
        }
        .stat-item {
          display: flex;
          justify-content: space-between;
          padding: 8px 0;
          border-bottom: 1px dashed #E2E8F0;
          font-size: 12.5px;
        }
        .stat-item strong {
          color: #0F172A;
        }

        /* Table */
        .table-wrap {
          border: 1px solid #E2E8F0;
          border-radius: 14px;
          overflow: hidden;
          margin-bottom: 28px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          text-align: left;
        }
        th {
          background-color: #F8FAFC;
          color: #475569;
          font-weight: 700;
          font-size: 11px;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          padding: 12px 8px;
          border-bottom: 1.5px solid #E2E8F0;
        }

        /* Footer */
        .doc-footer {
          border-top: 1.5px solid #F1F5F9;
          padding-top: 20px;
          text-align: center;
          font-size: 11px;
          color: #94A3B8;
          line-height: 1.6;
        }

        @media print {
          body {
            background-color: #FFFFFF;
            padding: 0;
            margin: 0;
          }
          .container {
            border: none;
            box-shadow: none;
            padding: 0;
            max-width: 100%;
          }
          .no-print {
            display: none !important;
          }
        }

        @media (max-width: 640px) {
          .container {
            padding: 20px 16px;
          }
          .summary-grid {
            grid-template-columns: 1fr;
          }
          .section-split {
            grid-template-columns: 1fr;
          }
          .status-banner {
            flex-direction: column;
            align-items: flex-start;
          }
          .status-amount-badge {
            text-align: left;
          }
        }
      </style>
    </head>
    <body>
      <!-- Action Bar (hidden when printing) -->
      <div class="action-bar no-print">
        <div style="font-size: 13px; font-weight: 600; color: #475569;">
          📄 Laporan Keuangan: <b>${monthLabel}</b>
        </div>
        <div style="display: flex; gap: 8px;">
          <a href="/dashboard" class="action-btn secondary">
            ← Dashboard
          </a>
          <button onclick="window.print()" class="action-btn">
            🖨️ Cetak / Simpan PDF
          </button>
        </div>
      </div>

      <div class="container">
        <!-- Document Header -->
        <div class="doc-header">
          <div class="brand">
            <div class="brand-icon">💸</div>
            <div>
              <h1 class="brand-title">Uangku</h1>
              <p class="brand-subtitle">Personal Finance & Budget Tracker</p>
            </div>
          </div>
          <div class="doc-meta">
            <div>Pengguna: <strong>${user.name}</strong></div>
            <div>Email: <strong>${user.email}</strong></div>
            <div>Periode Laporan: <strong>${monthLabel}</strong></div>
            <div>Tanggal Dibuat: <strong>${printDateStr}</strong></div>
          </div>
        </div>

        <!-- Highlighted Status Banner: SURPLUS / DEFISIT -->
        <div class="status-banner">
          <div class="status-banner-left">
            <div class="status-icon-box">
              ${isSurplus ? '📈' : isDeficit ? '📉' : '⚖️'}
            </div>
            <div>
              <div class="status-badge-title">${statusLabel}</div>
              <h2 class="status-badge-heading">
                ${isSurplus ? 'Status Finansial: Surplus' : isDeficit ? 'Status Finansial: Defisit' : 'Status Finansial: Seimbang'}
              </h2>
              <p class="status-banner-desc">
                ${
                  isSurplus
                    ? `Pemasukan bulan ini melampaui seluruh pengeluaran. Anda memiliki surplus kas bersih.`
                    : isDeficit
                    ? `Total pengeluaran melebihi total pemasukan bulan ini. Disarankan menekan pos belanja konsumtif.`
                    : `Pemasukan dan pengeluaran berada dalam posisi seimbang (impas).`
                }
              </p>
            </div>
          </div>
          <div class="status-amount-badge">
            <div style="font-size: 11px; font-weight: 700; color: #64748B; text-transform: uppercase;">
              ${isSurplus ? 'Surplus Bersih' : isDeficit ? 'Defisit Bersih' : 'Selisih'}
            </div>
            <div class="status-amount-val">
              ${netSavings >= 0 ? '+' : ''}${formatIDR(netSavings)}
            </div>
          </div>
        </div>

        <!-- Financial Summary Grid -->
        <div class="summary-grid">
          <div class="card" style="border-left: 4px solid #10B981;">
            <div class="card-label">Total Pemasukan</div>
            <div class="card-value val-income">+${formatIDR(totalIncome)}</div>
            <div style="font-size: 11px; color: #64748B; margin-top: 4px;">${incomeTx.length} transaksi pemasukan</div>
          </div>
          <div class="card" style="border-left: 4px solid #EF4444;">
            <div class="card-label">Total Pengeluaran</div>
            <div class="card-value val-expense">-${formatIDR(totalExpense)}</div>
            <div style="font-size: 11px; color: #64748B; margin-top: 4px;">${expenseTx.length} transaksi pengeluaran</div>
          </div>
          <div class="card" style="border-left: 4px solid ${statusColor}; background: ${statusBg};">
            <div class="card-label">Saldo Bersih (Selisih)</div>
            <div class="card-value val-balance">${netSavings >= 0 ? '+' : ''}${formatIDR(netSavings)}</div>
            <div style="font-size: 11px; font-weight: 600; color: ${statusColor}; margin-top: 4px;">
              ${isSurplus ? '✅ Surplus Finansial' : isDeficit ? '⚠️ Defisit Finansial' : '⚖️ Seimbang'}
            </div>
          </div>
        </div>

        <!-- Split Section: Rekap Kategori & Analisis Finansial -->
        <div class="section-split">
          <!-- Left: Alokasi Pengeluaran per Kategori -->
          <div class="panel">
            <h3 class="section-title">Alokasi per Kategori</h3>
            ${
              categoryRowsHTML ||
              `<p style="font-size: 12px; color: #94A3B8; text-align: center; margin: 30px 0;">Belum ada pengeluaran di periode ini.</p>`
            }
          </div>

          <!-- Right: Analisis Kesehatan Finansial -->
          <div class="panel">
            <h3 class="section-title">Analisis Rasio Finansial</h3>
            <div class="analysis-text">
              <div class="stat-item">
                <span>Total Transaksi</span>
                <strong>${monthTx.length} kali</strong>
              </div>
              <div class="stat-item">
                <span>Rasio Beban Pengeluaran</span>
                <strong style="color: ${expenseRatio > 100 ? '#EF4444' : '#10B981'};">${expenseRatio}%</strong>
              </div>
              <div class="stat-item">
                <span>Rasio Tabungan / Surplus</span>
                <strong style="color: ${savingsRate >= 20 ? '#10B981' : savingsRate > 0 ? '#F59E0B' : '#EF4444'};">
                  ${savingsRate >= 0 ? '+' : ''}${savingsRate}%
                </strong>
              </div>
              <div style="margin-top: 16px; font-size: 12px; line-height: 1.6; color: #64748B; background: #F8FAFC; padding: 12px; border-radius: 8px;">
                💡 <b>Catatan Finansial:</b><br>
                ${
                  isSurplus
                    ? `Performa finansial Anda sangat baik. Dari seluruh pemasukan, Anda mampu mengalokasikan <b>${savingsRate}%</b> sebagai surplus tabungan. Pertahankan kebiasaan positif ini!`
                    : isDeficit
                    ? `Pengeluaran Anda melampaui kapasitas penerimaan sebesar <b>${formatIDR(Math.abs(netSavings))}</b>. Periksa kembali pos pengeluaran terbesar untuk memulihkan stabilitas anggaran Anda.`
                    : `Pemasukan setara dengan pengeluaran. Disarankan untuk mulai menyisihkan minimal 10-20% sebagai dana darurat di bulan depan.`
                }
              </div>
            </div>
          </div>
        </div>

        <!-- Transactions Table -->
        <h3 class="section-title" style="margin-bottom: 12px;">Rincian Transaksi (${monthLabel})</h3>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th style="width: 36px; text-align: center;">No</th>
                <th style="width: 110px;">Tanggal</th>
                <th style="width: 110px;">Kategori</th>
                <th>Catatan / Keterangan</th>
                <th style="width: 90px; text-align: center;">Tipe</th>
                <th style="width: 130px; text-align: right;">Nominal</th>
              </tr>
            </thead>
            <tbody>
              ${
                tableRowsHTML ||
                `<tr><td colspan="6" style="padding: 30px; text-align: center; color: #94A3B8; font-size: 12px;">Belum ada catatan transaksi pada periode ${monthLabel}</td></tr>`
              }
            </tbody>
          </table>
        </div>

        <!-- Footer -->
        <div class="doc-footer">
          <p>Laporan ini digenerate secara otomatis oleh <b>Uangku — Personal Finance App</b> untuk pengguna <b>${user.name}</b>.</p>
          <p>© ${new Date().getFullYear()} Uangku. Dokumen ini sah dan dapat disimpan sebagai arsip PDF pribadi.</p>
        </div>
      </div>

      ${
        autoPrint
          ? `
        <script>
          window.onload = function() {
            setTimeout(function() {
              window.print();
            }, 600);
          };
        </script>
      `
          : ''
      }
    </body>
    </html>
  `;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
    },
  });
};
