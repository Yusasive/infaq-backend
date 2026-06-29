import PDFDocument from 'pdfkit';

export interface DonationReceiptData {
  reference: string;
  donorName: string;
  donorEmail: string;
  amountKobo: bigint;
  currency: string;
  campaignTitle: string;
  campaignSlug: string;
  createdAt: Date;
}

export interface DonationHistoryRow {
  reference: string;
  campaignTitle: string;
  amountKobo: bigint;
  currency: string;
  createdAt: Date;
  isRecurring: boolean;
}

function formatKobo(kobo: bigint, currency: string): string {
  const symbol = currency === 'NGN' ? '₦' : '$';
  return `${symbol}${(Number(kobo) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function buildReceiptPdf(data: DonationReceiptData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument({ margin: 50, size: 'A4' });

    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(22).font('Helvetica-Bold').text('infaq.ng', { align: 'center' });
    doc
      .fontSize(12)
      .font('Helvetica')
      .text('Shariah-Compliant Donation Platform', { align: 'center' });
    doc.moveDown(0.5);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
    doc.moveDown();

    doc.fontSize(18).font('Helvetica-Bold').text('Donation Receipt', { align: 'center' });
    doc
      .fontSize(11)
      .font('Helvetica')
      .text('Barakallahu feekum — May Allah bless you!', { align: 'center' });
    doc.moveDown();

    const addRow = (label: string, value: string) => {
      doc.font('Helvetica-Bold').text(label + ':', { continued: true, width: 180 });
      doc.font('Helvetica').text(' ' + value);
    };

    addRow('Reference', data.reference);
    addRow('Donor', data.donorName || 'Anonymous');
    addRow('Email', data.donorEmail);
    addRow('Campaign', data.campaignTitle);
    addRow('Amount', formatKobo(data.amountKobo, data.currency));
    addRow('Date', data.createdAt.toLocaleDateString('en-NG', { dateStyle: 'long' }));

    doc.moveDown();
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
    doc.moveDown(0.5);
    doc
      .fontSize(9)
      .fillColor('grey')
      .text(
        'This receipt is issued by infaq.ng. All donations are for the stated campaign purpose only. ' +
          'This document may be used for Zakat calculation purposes where applicable.',
        { align: 'center' },
      );

    doc.end();
  });
}

export function buildDonationHistoryPdf(
  donorName: string,
  rows: DonationHistoryRow[],
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);

    doc
      .fontSize(18)
      .font('Helvetica-Bold')
      .text('infaq.ng — Donation History', { align: 'center' });
    doc.fontSize(11).font('Helvetica').text(`Donor: ${donorName}`, { align: 'center' });
    doc
      .fontSize(10)
      .text(`Generated: ${new Date().toLocaleDateString('en-NG', { dateStyle: 'long' })}`, {
        align: 'center',
      });
    doc.moveDown();
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
    doc.moveDown(0.5);

    if (rows.length === 0) {
      doc.fontSize(12).text('No donation history found.', { align: 'center' });
    } else {
      // Table header
      const colX = [50, 200, 370, 460];
      doc.fontSize(9).font('Helvetica-Bold');
      doc.text('Date', colX[0], doc.y, { width: 140, continued: true });
      doc.text('Campaign', colX[1], doc.y, { width: 160, continued: true });
      doc.text('Amount', colX[2], doc.y, { width: 80, continued: true });
      doc.text('Type', colX[3], doc.y, { width: 80 });
      doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();

      doc.fontSize(9).font('Helvetica');
      let total = 0n;
      for (const row of rows) {
        const y = doc.y + 4;
        doc.text(row.createdAt.toLocaleDateString('en-NG'), colX[0], y, {
          width: 140,
          continued: true,
        });
        doc.text(row.campaignTitle.slice(0, 28), colX[1], y, { width: 160, continued: true });
        doc.text(formatKobo(row.amountKobo, row.currency), colX[2], y, {
          width: 80,
          continued: true,
        });
        doc.text(row.isRecurring ? 'Recurring' : 'One-time', colX[3], y, { width: 80 });
        total += row.amountKobo;
        if (doc.y > 740) {
          doc.addPage();
        }
      }

      doc.moveDown(0.5);
      doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke();
      doc
        .font('Helvetica-Bold')
        .text(`Total Donated: ${formatKobo(total, rows[0]?.currency ?? 'NGN')}`, {
          align: 'right',
        });
    }

    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}
