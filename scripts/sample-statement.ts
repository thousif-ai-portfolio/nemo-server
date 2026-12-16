// Makes fictional bank statements for tests and the demo video. No real person or account.
import PDFDocument from 'pdfkit';
import { createWriteStream, mkdirSync } from 'node:fs';

type Row = [string, string, number]; // date, narration, + in / - out
const november: Row[] = [
  ['01/11/2026', 'NEFT-PIXELWORKS STUDIO-SALARY NOV', 52000], ['02/11/2026', 'UPI-GREENVIEW PG RENT-9988776655', -12500],
  ['03/11/2026', 'UPI-BIGBASKET-bigbasket@ybl', -2140.5], ['04/11/2026', 'ACH D-NETFLIX INDIA', -649], ['05/11/2026', 'UPI-SWIGGY-swiggy@axl', -412],
  ['06/11/2026', 'UPI-NAMMA METRO RECHARGE', -500], ['07/11/2026', 'ACH D-SPOTIFY PREMIUM', -119], ['08/11/2026', 'UPI-ZOMATO-zomato@hdfc', -685],
  ['09/11/2026', 'BILLPAY-BESCOM ELECTRICITY', -1180], ['10/11/2026', 'NACH-BAJAJ FINSERV EMI 04/12', -3200], ['11/11/2026', 'UPI-BLINKIT-blinkit@icici', -934],
  ['13/11/2026', 'POS 4591XXXX MYNTRA FASHION', -2899], ['14/11/2026', 'UPI-UBER INDIA-uber@axis', -318], ['15/11/2026', 'UPI-RAHUL VERMA-rahulv@okaxis', -1500],
  ['16/11/2026', 'UPI-BOOKMYSHOW-bms@paytm', -760], ['17/11/2026', 'NEFT-CLIENT KAVYA DESIGNS FREELANCE', 8000], ['18/11/2026', 'UPI-AIRTEL BROADBAND', -943],
  ['20/11/2026', 'UPI-SWIGGY-swiggy@axl', -538], ['21/11/2026', 'UPI-APOLLO PHARMACY', -427], ['22/11/2026', 'UPI-ZEPTO-zepto@ybl', -1265.75],
  ['24/11/2026', 'ACH D-CHATGPT SUBSCRIPTION', -399], ['25/11/2026', 'POS 4591XXXX AMAZON RETAIL', -1749], ['27/11/2026', 'UPI-ZOMATO-zomato@hdfc', -920],
  ['28/11/2026', 'UPI-RAPIDO-rapido@ybl', -146], ['30/11/2026', 'INT.PD:01-09-2026 TO 30-11-2026', 212],
];
const december: Row[] = [
  ['01/12/2026', 'NEFT-PIXELWORKS STUDIO-SALARY DEC', 52000], ['02/12/2026', 'UPI-GREENVIEW PG RENT-9988776655', -12500], ['03/12/2026', 'UPI-BIGBASKET-bigbasket@ybl', -1985],
  ['04/12/2026', 'ACH D-NETFLIX INDIA', -649], ['05/12/2026', 'UPI-SWIGGY-swiggy@axl', -624], ['06/12/2026', 'UPI-NAMMA METRO RECHARGE', -500], ['07/12/2026', 'ACH D-SPOTIFY PREMIUM', -119],
  ['08/12/2026', 'POS 4591XXXX DECATHLON SPORTS', -3499], ['09/12/2026', 'BILLPAY-BESCOM ELECTRICITY', -1244], ['10/12/2026', 'NACH-BAJAJ FINSERV EMI 05/12', -3200],
  ['11/12/2026', 'UPI-ZOMATO-zomato@hdfc', -1120], ['12/12/2026', 'UPI-PVR INOX CINEMAS', -890], ['13/12/2026', 'UPI-BLINKIT-blinkit@icici', -748], ['14/12/2026', 'UPI-UBER INDIA-uber@axis', -265],
];
const n = (v: number) => Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function write(file: string, rows: Row[], style: 'columns' | 'suffix', password?: string) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, ...(password ? { userPassword: password, ownerPassword: 'owner' } : {}) });
  doc.pipe(createWriteStream(file));
  doc.fontSize(17).font('Helvetica-Bold').text('Sample Bank of India Ocean', 40, 40).fontSize(9).font('Helvetica')
    .text('FICTIONAL STATEMENT FOR DEMONSTRATION', 40, 62).text('Account holder: Asha Demo     Account: XXXXXX4321', 40, 76);
  let y = 110, balance = 18450;
  const right = (t: string, x: number) => doc.text(t, x - 80, y, { width: 80, align: 'right', lineBreak: false });
  const header = () => {
    doc.font('Helvetica-Bold').fontSize(8.5);
    doc.text('Date', 40, y, { lineBreak: false }); doc.text('Narration', 105, y, { lineBreak: false });
    if (style === 'columns') { right('Withdrawal Amt.', 400); right('Deposit Amt.', 478); } else right('Amount', 440);
    right('Closing Balance', 555); y += 20; doc.font('Helvetica');
  };
  header();
  doc.text('Opening Balance', 105, y, { lineBreak: false }); right(n(balance), 555); y += 18;
  for (const [date, text, value] of rows) {
    if (y > 760) { doc.addPage(); y = 50; header(); }
    balance += value;
    doc.text(date, 40, y, { lineBreak: false });
    const cut = text.length > 30 ? Math.max(text.lastIndexOf(' ', 30), text.lastIndexOf('-', 30)) : text.length;
    const [first, rest] = [text.slice(0, cut), text.slice(cut + 1)];
    doc.text(first, 105, y, { lineBreak: false });
    if (style === 'columns') right(n(value), value < 0 ? 400 : 478); else right(`${n(value)} ${value < 0 ? 'Dr' : 'Cr'}`, 440);
    right(n(balance), 555);
    if (rest) { y += 11; doc.text(rest, 105, y, { lineBreak: false }); }
    y += 18;
  }
  doc.end();
}
mkdirSync('samples', { recursive: true });
write('samples/statement-nov-dec.pdf', [...november, ...december], 'columns');
write('samples/statement-suffix.pdf', november, 'suffix');
write('samples/statement-locked.pdf', november, 'columns', 'asha1999');
const blank = new PDFDocument(); blank.pipe(createWriteStream('samples/not-a-statement.pdf')); blank.rect(50, 50, 300, 300).fill('#ccc'); blank.end();
