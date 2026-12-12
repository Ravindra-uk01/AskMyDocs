/**
 * Generates the sample PDFs in sample-docs/ for trying the app by hand.
 *   npx tsx tests/fixtures/make-sample-docs.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const OUT = path.resolve(__dirname, '../../../sample-docs');

type Block =
  | { h1: string }
  | { h2: string }
  | { p: string }
  | { table: string[][]; widths: number[] }
  | { pageBreak: true };

const PAGE = { w: 595, h: 842, margin: 56 }; // A4

async function render(title: string, blocks: Block[], header?: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    page = doc.addPage([PAGE.w, PAGE.h]);
    pages.push(page);
    y = PAGE.h - PAGE.margin - (header ? 24 : 0);
  };
  const ensure = (needed: number) => {
    if (y - needed < PAGE.margin + 24) newPage();
  };
  const wrap = (text: string, font: PDFFont, size: number, width: number) => {
    const lines: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
      const test = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(test, size) > width && line) {
        lines.push(line);
        line = word;
      } else line = test;
    }
    if (line) lines.push(line);
    return lines;
  };
  const textWidth = PAGE.w - PAGE.margin * 2;

  newPage();
  for (const b of blocks) {
    if ('pageBreak' in b) {
      newPage();
    } else if ('h1' in b) {
      ensure(40);
      page.drawText(b.h1, { x: PAGE.margin, y, size: 18, font: bold, color: rgb(0.1, 0.1, 0.3) });
      y -= 32;
    } else if ('h2' in b) {
      ensure(30);
      y -= 6;
      page.drawText(b.h2, { x: PAGE.margin, y, size: 13, font: bold });
      y -= 20;
    } else if ('p' in b) {
      for (const line of wrap(b.p, regular, 10.5, textWidth)) {
        ensure(16);
        page.drawText(line, { x: PAGE.margin, y, size: 10.5, font: regular });
        y -= 15;
      }
      y -= 7;
    } else if ('table' in b) {
      const rowH = 18;
      b.table.forEach((row, r) => {
        ensure(rowH + 4);
        let x = PAGE.margin;
        if (r === 0) {
          page.drawRectangle({ x: x - 4, y: y - 5, width: textWidth + 8, height: rowH, color: rgb(0.92, 0.93, 0.97) });
        }
        row.forEach((cell, c) => {
          page.drawText(cell, { x, y, size: 10, font: r === 0 ? bold : regular });
          x += b.widths[c];
        });
        page.drawLine({
          start: { x: PAGE.margin - 4, y: y - 6 },
          end: { x: PAGE.margin + textWidth + 4, y: y - 6 },
          thickness: 0.5,
          color: rgb(0.8, 0.8, 0.85),
        });
        y -= rowH;
      });
      y -= 10;
    }
  }

  pages.forEach((p, i) => {
    if (header) p.drawText(header, { x: PAGE.margin, y: PAGE.h - 36, size: 8.5, font: regular, color: rgb(0.45, 0.45, 0.5) });
    p.drawText(`Page ${i + 1} of ${pages.length}`, { x: PAGE.w - PAGE.margin - 60, y: 30, size: 8.5, font: regular, color: rgb(0.45, 0.45, 0.5) });
  });
  return Buffer.from(await doc.save());
}

function lease(version: 1 | 2): Block[] {
  const rent = version === 1 ? 'Rs 28,000' : 'Rs 30,500';
  const late = version === 1 ? 'Rs 500' : 'Rs 750';
  return [
    { h1: 'Residential Lease Agreement' },
    { p: `Greenfield Apartments, Flat B-704, Sector 62, Noida. Version ${version}, ${version === 1 ? '10 January 2026' : '15 March 2026'}.` },
    { p: 'This agreement is made between Greenfield Estates Pvt Ltd (the Landlord) and the person named in Schedule A (the Tenant). It sets out the terms on which the Tenant may occupy the flat.' },
    { h2: '1. Term' },
    { p: 'The lease runs for 11 months starting on 1 February 2026. It may be renewed for a further 11 months by written agreement of both parties at least 30 days before it ends.' },
    { h2: '2. Rent and deposit' },
    { p: `The monthly rent is ${rent}, payable on or before the 5th day of each month by bank transfer. The Tenant pays a refundable security deposit equal to three months of rent, returned within 30 days of handing back the keys, less any deductions for damage beyond normal wear and tear.` },
    { p: `If rent is paid after the 5th, a late fee of ${late} per day applies until payment is received.` },
    { pageBreak: true },
    { h2: '3. Monthly charges' },
    { p: 'In addition to rent, the following charges apply each month.' },
    {
      table: [
        ['Charge', 'Amount', 'Paid to'],
        ['Society maintenance', 'Rs 3,200', 'Resident Welfare Association'],
        ['Covered parking (1 car)', 'Rs 1,500', 'Landlord'],
        ['Water', 'Actual usage', 'Noida Authority'],
        ['Electricity', 'Actual usage', 'Power company'],
        ['Power backup', 'Rs 600', 'Resident Welfare Association'],
      ],
      widths: [190, 110, 180],
    },
    { h2: '4. Pets' },
    {
      p:
        version === 1
          ? 'Pets are not allowed in the flat.'
          : 'One pet (a cat or a dog) is allowed with the Landlord\'s written consent and an additional refundable pet deposit of Rs 10,000.',
    },
    { h2: '5. Ending the lease' },
    { p: 'Either party may end the lease with two months written notice. If the Tenant leaves before the end of the first six months, one month of rent is forfeited from the security deposit.' },
    { pageBreak: true },
    { h2: '6. Repairs and maintenance' },
    { p: 'The Landlord is responsible for structural repairs, plumbing failures and the replacement of fixed appliances that stop working through normal use. The Tenant is responsible for minor repairs under Rs 2,000, such as replacing bulbs, tap washers and fuses.' },
    { p: 'Repair requests must be raised through the Greenfield resident portal. Urgent issues (water leaks, electrical faults) are attended to within 24 hours; other requests within 5 working days.' },
    { h2: '7. House rules' },
    { p: 'Quiet hours are from 10:00 pm to 7:00 am. Moving furniture in or out is permitted only between 9:00 am and 6:00 pm, with 48 hours notice to the society office. Smoking is not allowed in common areas.' },
    { h2: 'Schedule A' },
    { p: 'Tenant name, ID details and emergency contact are recorded in the signed copy held by the Landlord.' },
  ];
}

const priceList: Block[] = [
  { h1: 'Acme Cloud Storage: Price List 2026' },
  { p: 'Prices are per month in Indian rupees and exclude 18% GST. Annual billing receives a 15% discount. Prices are valid from 1 January 2026 until 31 December 2026.' },
  { h2: 'Plans' },
  {
    table: [
      ['Plan', 'Price / month', 'Users', 'Storage', 'Support'],
      ['Starter', 'Rs 499', '1', '100 GB', 'Email, 48h'],
      ['Team', 'Rs 2,499', 'up to 10', '1 TB', 'Email, 24h'],
      ['Business', 'Rs 7,999', 'up to 50', '5 TB', 'Phone, 4h'],
      ['Enterprise', 'Contact sales', 'Unlimited', 'Custom', 'Dedicated manager, 1h'],
    ],
    widths: [90, 100, 80, 80, 140],
  },
  { h2: 'Add-ons' },
  {
    table: [
      ['Add-on', 'Price / month', 'Available on'],
      ['Extra 1 TB storage', 'Rs 1,200', 'Team, Business'],
      ['Advanced audit logs', 'Rs 1,500', 'Business, Enterprise'],
      ['Single sign-on (SSO)', 'Rs 2,000', 'Business, Enterprise'],
      ['Extra user', 'Rs 199', 'Team, Business'],
    ],
    widths: [180, 110, 200],
  },
  { h2: 'Discounts and terms' },
  { p: 'Registered non-profits and educational institutions receive 30% off any plan. Discounts cannot be combined, except the annual billing discount, which applies on top.' },
  { p: 'Plans can be upgraded at any time; the difference is charged pro rata. Downgrades take effect at the next billing date. Data in a cancelled account is kept for 30 days and then permanently deleted.' },
];

const clinicGuide: Block[] = [
  { h1: 'Sunrise Family Clinic: Patient Guide' },
  { p: 'Welcome to Sunrise Family Clinic, 14 Lajpat Nagar, New Delhi. This guide explains how appointments, fees and reports work.' },
  { h2: 'Opening hours' },
  {
    table: [
      ['Department', 'Weekdays', 'Saturday', 'Sunday'],
      ['General OPD', '9:00 - 20:00', '9:00 - 14:00', 'Closed'],
      ['Pathology lab', '7:30 - 18:00', '7:30 - 13:00', '8:00 - 11:00'],
      ['Pharmacy', '8:00 - 22:00', '8:00 - 22:00', '9:00 - 18:00'],
      ['Physiotherapy', '10:00 - 18:00', '10:00 - 14:00', 'Closed'],
    ],
    widths: [130, 110, 110, 110],
  },
  { h2: 'Appointments' },
  { p: 'Appointments can be booked by phone on 011-4000-1234 or through the Sunrise app. Please arrive 10 minutes early. Appointments cancelled less than 24 hours in advance are charged a Rs 200 cancellation fee, except in medical emergencies.' },
  { h2: 'Consultation fees' },
  {
    table: [
      ['Consultation', 'Fee', 'Follow-up within 7 days'],
      ['General physician', 'Rs 600', 'Free'],
      ['Paediatrician', 'Rs 800', 'Free'],
      ['Dermatologist', 'Rs 1,000', 'Rs 500'],
      ['Teleconsultation', 'Rs 400', 'Free'],
    ],
    widths: [150, 100, 200],
  },
  { pageBreak: true },
  { h2: 'Lab tests and reports' },
  { p: 'Routine blood test reports are ready within 24 hours. Culture tests take 72 hours. Reports are shared on the Sunrise app and by email; printed copies are available at the front desk.' },
  { p: 'For fasting tests, please do not eat for 10 to 12 hours before the sample is collected. Water is allowed.' },
  { h2: 'Payments and insurance' },
  { p: 'We accept cash, UPI and all major cards. Cashless treatment is available for patients insured with partner insurers; please bring your insurance card and a photo ID.' },
  { h2: 'Your records and privacy' },
  { p: 'Medical records are kept for 7 years. You can request a copy of your records at the front desk; copies are provided within 3 working days.' },
];

/** A page with only shapes and no text layer, like a photographed or scanned receipt. */
async function scannedLookalike(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 595]);
  page.drawRectangle({ x: 30, y: 30, width: 360, height: 535, color: rgb(0.97, 0.96, 0.92) });
  for (let i = 0; i < 18; i++) {
    const w = 120 + ((i * 53) % 200);
    page.drawRectangle({ x: 60, y: 520 - i * 26, width: w, height: 9, color: rgb(0.55, 0.55, 0.55) });
  }
  page.drawRectangle({ x: 250, y: 60, width: 110, height: 40, borderColor: rgb(0.3, 0.3, 0.3), borderWidth: 1.5 });
  return Buffer.from(await doc.save());
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const files: [string, Buffer][] = [
    ['lease-agreement-v1.pdf', await render('Residential Lease Agreement v1', lease(1), 'Greenfield Apartments - Lease Agreement')],
    ['lease-agreement-v2.pdf', await render('Residential Lease Agreement v2', lease(2), 'Greenfield Apartments - Lease Agreement')],
    ['acme-cloud-price-list.pdf', await render('Acme Cloud Price List 2026', priceList)],
    ['clinic-patient-guide.pdf', await render('Sunrise Family Clinic Patient Guide', clinicGuide, 'Sunrise Family Clinic')],
    ['scanned-receipt.pdf', await scannedLookalike()],
  ];
  for (const [name, data] of files) writeFileSync(path.join(OUT, name), data);
  console.log(`Wrote ${files.length} PDFs to ${OUT}`);
}

void main();
