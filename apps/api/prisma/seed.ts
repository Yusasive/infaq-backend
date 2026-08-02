import {
  PrismaClient,
  UserRole,
  CampaignStatus,
  CauseType,
  GivingType,
  RecipientType,
  UrgencyLevel,
  DonationStatus,
  PaymentGateway,
  DonorVisibility,
  ReviewAction,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createCipheriv, randomBytes, CipherGCM } from 'crypto';

const prisma = new PrismaClient();
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;

// Duplicated from src/common/utils/crypto.util.ts — this script is compiled standalone via
// tsconfig.seed.json with --rootDir ./prisma, so it can't import across that boundary.
// Ciphertext format: "gcm:<iv_hex>:<authtag_hex>:<encrypted_hex>", must stay in sync with
// the decrypt() counterpart in crypto.util.ts.
function encrypt(plaintext: string, encryptionKey: string): string {
  const key = Buffer.from(encryptionKey, 'hex');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv) as CipherGCM;
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const ngn = (naira: number) => BigInt(naira * 100);

// ─── Campaign story strings (plain HTML) ─────────────────────────────────────

const stories: Record<string, string> = {
  'urgent-rescue-relief-sheikh-tajudeen': `
<p>We are overjoyed to share the news that the wives and orphaned students taken from Darulkitab Islamic Training Centre have been safely released and reunited with Sheikh Dr. Tajudeen.</p>
<p>Thank you for your overwhelming support, your generous donations, and your sincere du'as during this trying time. This campaign is now closed, as the immediate need for ransom and emergency relief related to this incident has been met. May Allah reward everyone who contributed and protect our communities from such hardships.</p>
<p><em>May Allah ease all hardships and bring peace to our land. Ameen.</em></p>
  `.trim(),

  '1000-quran-donation-rally': `
<p>Give the gift that lasts — the gift of the Qur'an.</p>
<p>As important and powerful as the Qur'an is, many communities still struggle to afford their own copies. Over the past year, Abu Zaid Qur'an and Charity Foundation has been actively distributing Qur'ans to communities, helping many individuals and groups own their first personal copy of the Qur'an, which has greatly supported their learning and connection to the Book of Allah.</p>
<p>These distributions have reached:</p>
<ul>
  <li>Orphanage homes</li>
  <li>Correctional centers (including new Muslim reverts)</li>
  <li>Mosque communities</li>
  <li>Underserved neighborhoods where access to Qur'ans is limited</li>
</ul>
<p>Recently, we have received numerous requests from communities urgently asking for Qur'ans, especially across Kano, Zaria, and surrounding areas. This is why we are launching the 1000 Qur'an Donation Rally.</p>
<p>We invite you to donate a Qur'an today and be part of spreading knowledge, guidance, and reward that continues long after today. Every Qur'an you give becomes a source of ongoing charity (Sadaqah Jariyah) for you.</p>
<p><em>Donate one Qur'an today — and share this campaign so others can give too. "Together, we can place the Qur'an into the hands of those who are waiting for it."</em></p>
  `.trim(),

  'help-mrs-fatimoh-hear-again': `
<p>A Mother's Silent World: Help Mrs. Fatimoh Hear Again</p>
<p>What began as hypertension and extreme fatigue has tragically resulted in Bilateral Severe Sensorineural Hearing Loss (SNHL). Today, Mrs. Fatimoh Badmus can speak, but she can no longer hear.</p>
<p>To regain her hearing and return to work, she urgently requires Resound Receiver-in-the-Canal (RIC) hearing aids for both ears. Total cost: ₦2,300,000.</p>
<p>Fatimoh is a resilient single mother and a petty trader. This medical crisis has hit at a breaking point — she has just exhausted her life savings to secure a new apartment after being asked to quit her former home. She is currently without the means to fund this essential surgery and equipment.</p>
<p>We appeal to your kindness to help this mother regain her livelihood and communicate with her children once more.</p>
  `.trim(),

  'support-visually-impaired-student-dahiru': `
<p>Dahiru Abdul Hamid Idris is a visually impaired student pursuing his MSc in Peace and Conflict Resolution at the National Open University of Nigeria. Despite being born with visual impairment, he remains determined to become a role model and contribute meaningfully to building peace within his community.</p>
<p>He is currently working on an important research project titled: <em>"An Assessment of the Role of Peace Education in Promoting a Peaceable Society in Kano State."</em></p>
<p>To successfully complete this project, he requires ₦150,000 to cover essential academic and research needs. These funds will cover data collection, research materials, and other necessary academic expenses.</p>
<p>Your support today will not only help him complete his studies but will also empower a future peace advocate who is committed to making society better. Every contribution brings him closer to achieving his dream and inspiring many others facing similar challenges.</p>
  `.trim(),

  'emergency-maternal-health-khadija': `
<p>As-salāmu ʿalaykum wa raḥmatullāhi wa barakātuh,</p>
<p>We humbly bring to the attention of the Muslim community the condition of our dear sister Khadija, a revert to Islam, who is preparing for a Cesarean Section (C-Section) due to medical indications related to her spinal condition.</p>
<p>This moment is especially delicate, as she has lost three children in the past during childbirth, making this delivery one that requires urgent medical care and collective support. The total cost for the surgery and the two essential RhoGAM injections required before and after delivery is ₦380,000. With the help of family and kind supporters, we successfully raised ₦405,000, surpassing our goal to secure a safe delivery for both mother and child. Alhamdulillāh, the campaign is now completed.</p>
<p>Allah reminds us: <em>"The believers are but brothers..." (Qur'an 49:10).</em></p>
<p>And the Messenger of Allah ﷺ said: <em>"Whoever relieves a believer of a hardship of this world, Allah will relieve him of a hardship on the Day of Resurrection." (Sahih Muslim).</em></p>
<p>May Allah reward your compassion and make this charity a source of relief for you in this life and the next. Jazakumullahu khayran.</p>
  `.trim(),

  'medical-bills-pain-paralysis': `
<p>During the month of October 2025, we were contacted to help raise an emergency fund to cover for the medical bills of Grandma Mrs. Oladele, who is currently suffering from pain and paralysis.</p>
<p>The family had tried to cover the bills for the treatment of the disease, which she has been battling for about 6 months earlier. As time ran by, the family could not take care of the bill (about 2 million naira) alone anymore and decided to reach out to us for public fundraising.</p>
<p>A fundraising campaign was launched that generated above 200,000 naira within the first two weeks, and the campaign is still on.</p>
<p>With this money, the family was able to:</p>
<ul>
  <li>Register her for treatment in a private traditional Islamic hospital.</li>
  <li>Buy her necessary herbal medications.</li>
  <li>Conduct periodic tests to ascertain the health improvement status.</li>
  <li>Pay for physiotherapy and acupuncture, and also get her a private physiotherapist.</li>
</ul>
<p>This intervention is still ongoing, but we have been able to relieve the family of financial stress and grandma's health tensions.</p>
  `.trim(),

  'ramadan-welfare-support': `
<p>During Ramadan, Infaq.ng received a distress call from Abdulrahim, a Muslim brother caring for his elderly mother and family under extremely difficult conditions.</p>
<p>The family was struggling to afford even the most basic meals to break their fast. Their situation was verified, and it became clear that urgent welfare intervention was needed to help them sustain themselves during the sacred month.</p>
<p>Through the generosity of our donors, we raised ₦50,000, which provided:</p>
<ul>
  <li>Essential food support for the family</li>
  <li>Relief during the fasting period</li>
  <li>Dignity and comfort for an elderly mother</li>
  <li>Stability for the household throughout Ramadan</li>
</ul>
<p>This intervention, though modest in size, had a profound impact — reminding a vulnerable family that they were not forgotten.</p>
  `.trim(),

  'orphan-student-debt-relief': `
<p>During Ramadan 2025, we responded to an urgent case involving Zainab, an orphaned student who had fallen into a severe debt crisis.</p>
<p>Facing a school fee deadline with no financial support, Zainab took a loan from a digital lending app to secure her studentship. As the loan's interest rapidly accumulated, she became overwhelmed and reached a point where she almost took her own life, according to the report we received.</p>
<p>When her situation was brought to our attention, we immediately launched an emergency campaign. Within just two days, our community raised ₦200,000, enabling us to:</p>
<ul>
  <li>Clear her outstanding debt</li>
  <li>Protect her from further financial exploitation</li>
  <li>Restore her emotional stability and hope</li>
  <li>Ensure she could continue her education safely</li>
</ul>
<p>This intervention was not just financial relief — it was life-saving support for an orphaned student in urgent distress.</p>
  `.trim(),

  'maternal-health-family-welfare': `
<p>In 2024, Infaq.ng launched a health and welfare support campaign for Yusuf Abdurrahim, a hardworking family man facing a critical moment.</p>
<p>His wife was heavily pregnant and due for childbirth, but the family lacked sufficient funds to cover medical expenses. Although Yusuf was employed, his livelihood depended largely on work machines that had broken down, severely reducing his income at a crucial time. With medical bills approaching and limited financial capacity, the family urgently needed support.</p>
<p>Through the generosity of our donors, we successfully raised funds to:</p>
<ul>
  <li>Support the wife's safe childbirth and medical care</li>
  <li>Provide immediate welfare relief for the household</li>
  <li>Repair Yusuf's work equipment, restoring his ability to earn sustainably</li>
</ul>
<p>This campaign was not just about emergency intervention — it was about restoring dignity, protecting a mother and child, and stabilizing a family's long-term livelihood.</p>
  `.trim(),

  'school-fees-support-campaign': `
<p>In 2023, Infaq.ng launched a school fees support campaign to assist indigent Muslim students at the university who were at risk of losing their education due to financial hardship.</p>
<p>Many of the students needed partial payment support to remain enrolled. Among them was an orphan who had no financial backing and required full tuition assistance to continue his studies.</p>
<p>Through the generosity of our donors, we raised ₦300,000, which was disbursed directly toward the students' school fees. Payments were made transparently to ensure accountability and impact.</p>
  `.trim(),

  'save-kareemah-heart-surgery': `
<p><strong>URGENT APPEAL: HELP SAVE THE LIFE OF OUR SISTER</strong></p>
<p>Our dear sister, <strong>Kareemah Opeyemi Abubakar</strong>, a graduate of the University of Ilorin, Faculty of Education, has been diagnosed with a <strong>Congenital Heart Defect (CHD)</strong> known as <strong>Ebstein's Anomaly</strong>. She has already endured months of severe illness, repeated hospital visits, numerous investigations, and a major chest surgery.</p>
<p>Despite everything she has gone through, doctors have confirmed that she now requires <strong>open-heart surgery</strong> to save her life.</p>
<p>Unfortunately, the surgery has been delayed solely because of the financial burden.</p>
<p><strong>The estimated cost of the surgery is ₦15,000,000.</strong></p>
<p>No family should have to watch their loved one suffer simply because they cannot afford life-saving treatment.</p>
<p>Today, we have an opportunity to become part of her healing. Whether your contribution is ₦500, ₦1,000, ₦5,000, ₦10,000, or more, every naira brings her one step closer to surgery.</p>
<p>If you're unable to donate, please help by sharing this appeal across your WhatsApp Status, Telegram channels, Facebook, Instagram, and every platform available to you. A single share may reach the person Allah has chosen to complete this fundraising.</p>
<p><em>The Prophet ﷺ said: "Whoever saves one life, it is as though he has saved all mankind." (Qur'an 5:32)</em></p>
<p>Let us come together and be the means Allah uses to restore our sister's health.</p>
  `.trim(),

  'abu-hameedah-motorcycle': `
<p>Just days before Eid, Abu Hameedah's motorcycle — the very tool he used to provide for his pregnant wife and three daughters — was stolen. In a single moment, a hardworking father lost the means through which he fed his family, paid bills, and struggled each day to make ends meet.</p>
<p>Since then, life has become increasingly difficult for the family. What was once a modest but stable source of income is now gone, leaving them to face uncertainty and hardship. For Abu Hameedah, the pain is not just losing a motorcycle, but watching his ability to provide for his loved ones slip away.</p>
<p>Rather than giving temporary relief, we are helping Abu Hameedah regain his dignity and independence by replacing the motorcycle that sustained his family. Alhamdulillah, half of the amount has already been raised. We are now seeking compassionate hearts to help complete the balance of ₦350,000 and put this father back on the road.</p>
<p><em>The Prophet ﷺ said: "Whoever relieves a believer of a hardship in this world, Allah will relieve him of a hardship on the Day of Resurrection." (Muslim)</em></p>
<p>Help a father provide again. Help a family stand again.</p>
  `.trim(),

  'emergency-csection-umm-hanifah': `
<p>As-salāmu ʿalaykum wa raḥmatullāhi wa barakātuh.</p>
<p>Our dear sister, Umm Hanifah, urgently required a Cesarean Section (C-Section) to safely deliver her baby. Her family had been facing severe financial hardship, and while her husband was struggling to raise the required funds for the delivery, he was involved in an accident, making an already difficult situation even more painful.</p>
<p>We appealed to the kindness and compassion of the Ummah to help this family through this critical moment. Alhamdulillāh, through your generosity, the campaign goal was met in full and mother and child are safe.</p>
<p>Allah reminds us: <em>"Whoever relieves a believer of a hardship in this world, Allah will relieve him of a hardship on the Day of Resurrection." (Sahih Muslim)</em></p>
  `.trim(),

  'gift-a-shoe-today': `
<p><strong>Everyone needs a good fit to pursue their dreams.</strong></p>
<p>Many Almajiri children in Kano State walk barefoot daily on hot and rough roads, leaving painful stripes and wounds on their feet. We are raising this campaign to donate 100 pairs of shoes to those in need.</p>
<p>Through this campaign, we provide shoes to help these children walk with comfort, dignity, and confidence. A simple pair of shoes can restore hope and remind a child that they matter.</p>
<p>For now, this campaign is focused on Kano State, with plans to expand to Kaduna and Zaria soon.</p>
<p><strong>Join the "Gift a Shoe Today" Campaign.</strong></p>
<p>With just ₦2,000, you can buy a pair of shoes for an Almajiri child and put a smile on a young face.</p>
<p><em>Gift a Shoe Today. Put a Smile on the Face of the Needy.</em></p>
  `.trim(),
};

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log('🌱 Seeding database...\n');

  // ── Users ──────────────────────────────────────────────────────────────────

  const superAdmin = await prisma.user.upsert({
    where: { email: 'superadmin@infaq.ng' },
    update: {},
    create: {
      email: 'superadmin@infaq.ng',
      passwordHash: await bcrypt.hash('SuperAdmin@123', 12),
      role: UserRole.SUPER_ADMIN,
      firstName: 'Super',
      lastName: 'Admin',
      emailVerified: new Date(),
      mfaEnabled: false,
    },
  });

  const admin = await prisma.user.upsert({
    where: { email: 'admin@infaq.ng' },
    update: {},
    create: {
      email: 'admin@infaq.ng',
      passwordHash: await bcrypt.hash('Admin@123456', 12),
      role: UserRole.ADMIN,
      firstName: 'Platform',
      lastName: 'Admin',
      emailVerified: new Date(),
      mfaEnabled: false,
    },
  });

  const campaigner = await prisma.user.upsert({
    where: { email: 'campaigner@infaq.ng' },
    update: { isCampaigner: true },
    create: {
      email: 'campaigner@infaq.ng',
      passwordHash: await bcrypt.hash('Campaigner@123', 12),
      role: UserRole.DONOR,
      isCampaigner: true,
      firstName: 'Sample',
      lastName: 'Campaigner',
      emailVerified: new Date(),
    },
  });

  await prisma.user.upsert({
    where: { email: 'donor@infaq.ng' },
    update: {},
    create: {
      email: 'donor@infaq.ng',
      passwordHash: await bcrypt.hash('Donor@123456', 12),
      role: UserRole.DONOR,
      firstName: 'Sample',
      lastName: 'Donor',
      emailVerified: new Date(),
    },
  });

  console.log('✅ Users seeded\n');

  // ── Campaign definitions ───────────────────────────────────────────────────

  type CampaignSeed = {
    slug: string;
    title: string;
    tagline: string;
    causeType: CauseType;
    givingType: GivingType;
    recipientType: RecipientType;
    urgencyLevel: UrgencyLevel;
    status: CampaignStatus;
    goalNaira: number;
    raisedNaira: number;
    coverImages: string[];
    createdAt: Date;
    completedAt?: Date;
    bank?: { accountNumber: string; bankCode: string; bankName: string; accountName: string };
    milestones?: { label: string; targetNaira: number; reached?: boolean }[];
  };

  const campaignSeeds: CampaignSeed[] = [
    {
      slug: 'urgent-rescue-relief-sheikh-tajudeen',
      title: 'Urgent Appeal for Rescue and Relief',
      tagline:
        'Emergency campaign for the victims of the tragic kidnapping at Darulkitab Islamic Training Centre.',
      causeType: CauseType.EMERGENCY,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.ORGANISATION,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.COMPLETED,
      goalNaira: 20_000_000,
      raisedNaira: 7_755_000,
      coverImages: ['/images/Tajudeen/Dr-tajudeen.jpg'],
      createdAt: new Date('2026-04-20'),
      completedAt: new Date('2026-05-07'),
      bank: {
        accountNumber: '4973299785',
        bankCode: '50515',
        bankName: 'Moniepoint',
        accountName: 'Darulkitab',
      },
    },
    {
      slug: '1000-quran-donation-rally',
      title: "1000 Qur'an Donation Rally",
      tagline:
        "Join our mission to distribute 1000 copies of the Qur'an to orphanages, correctional centers, and underserved communities in Kano and Zaria.",
      causeType: CauseType.EDUCATION,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.CHARITY,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.LIVE,
      goalNaira: 2_500_000,
      raisedNaira: 250_000,
      coverImages: ['/images/Quran-donation/Artboard.png'],
      createdAt: new Date('2026-03-01'),
      bank: {
        accountNumber: '0019425597',
        bankCode: '301',
        bankName: 'Jaiz Bank',
        accountName: "Zayd Qur'an and Charitable Foundation",
      },
      milestones: [
        { label: "250 Qur'ans", targetNaira: 625_000 },
        { label: "500 Qur'ans", targetNaira: 1_250_000 },
        { label: "1000 Qur'ans", targetNaira: 2_500_000 },
      ],
    },
    {
      slug: 'help-mrs-fatimoh-hear-again',
      title: 'Urgent Medical Appeal: Help Mrs. Fatimoh Badmus Hear Again',
      tagline:
        'Mrs. Fatimoh Badmus has lost her hearing due to Bilateral Severe Sensorineural Hearing Loss. Help her regain her hearing and livelihood.',
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.LIVE,
      goalNaira: 2_300_000,
      raisedNaira: 150_000,
      coverImages: [
        '/images/mrs-fatimoh/mrs-fatimoh.jpg',
        '/images/mrs-fatimoh/mrs-fatimoh1.jpg',
        '/images/mrs-fatimoh/mrs-fatimoh2.jpg',
      ],
      createdAt: new Date('2026-04-01'),
    },
    {
      slug: 'support-visually-impaired-student-dahiru',
      title: "Support a Visually Impaired Student's Dream",
      tagline:
        'Help Dahiru Abdul Hamid Idris, a visually impaired MSc student, complete his research project on Peace Education in Kano State.',
      causeType: CauseType.EDUCATION,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.LIVE,
      goalNaira: 150_000,
      raisedNaira: 5_000,
      coverImages: ['/images/dahiru-faceless.png'],
      createdAt: new Date('2026-04-10'),
    },
    {
      slug: 'emergency-maternal-health-khadija',
      title: 'Emergency Maternal Health: Support for Sister Khadija',
      tagline:
        'Emergency support for Sister Khadija, a revert to Islam, preparing for a critical C-Section. Campaign successfully completed.',
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.COMPLETED,
      goalNaira: 380_000,
      raisedNaira: 405_000,
      coverImages: ['/images/maternal-health-faceless.png'],
      createdAt: new Date('2026-04-10'),
      completedAt: new Date('2026-04-23'),
    },
    {
      slug: 'medical-bills-pain-paralysis',
      title: 'Medical Bills Campaign for Pain and Paralysis',
      tagline:
        'Emergency fund to cover the medical bills of Grandma Mrs. Oladele, who is suffering from pain and paralysis, providing holistic treatment and care.',
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.COMPLETED,
      goalNaira: 2_000_000,
      raisedNaira: 200_000,
      coverImages: ['/images/medical-01.jpg'],
      createdAt: new Date('2025-10-01'),
      completedAt: new Date('2026-01-01'),
    },
    {
      slug: 'ramadan-welfare-support',
      title: 'Ramadan Welfare Support',
      tagline:
        "Emergency welfare intervention providing essential food and stability for Abdulrahim's family and his elderly mother during Ramadan.",
      causeType: CauseType.HUMANITARIAN,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.COMPLETED,
      goalNaira: 50_000,
      raisedNaira: 50_000,
      coverImages: ['/images/ramadan.jpg'],
      createdAt: new Date('2026-02-28'),
      completedAt: new Date('2026-03-20'),
    },
    {
      slug: 'orphan-student-debt-relief',
      title: 'Orphan Student Debt Relief',
      tagline:
        'Life-saving emergency support that cleared the severe debt of Zainab, an orphaned student, ensuring she could safely continue her education.',
      causeType: CauseType.ORPHAN,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.COMPLETED,
      goalNaira: 200_000,
      raisedNaira: 200_000,
      coverImages: ['/images/emergency-02.jpg'],
      createdAt: new Date('2025-03-01'),
      completedAt: new Date('2025-03-03'),
    },
    {
      slug: 'maternal-health-family-welfare',
      title: 'Maternal Health & Family Welfare',
      tagline:
        "Emergency intervention covering childbirth medical expenses, household welfare, and work equipment repair for Yusuf's family.",
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.COMPLETED,
      goalNaira: 500_000,
      raisedNaira: 500_000,
      coverImages: ['/images/emergency-01.jpg'],
      createdAt: new Date('2024-06-01'),
      completedAt: new Date('2024-08-01'),
    },
    {
      slug: 'school-fees-support-campaign',
      title: 'School Fees Support Campaign',
      tagline:
        'Assisted indigent Muslim university students, including full tuition for an orphan, preventing them from losing their education.',
      causeType: CauseType.EDUCATION,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.NORMAL,
      status: CampaignStatus.COMPLETED,
      goalNaira: 300_000,
      raisedNaira: 300_000,
      coverImages: ['/images/education-02.jpg'],
      createdAt: new Date('2023-09-01'),
      completedAt: new Date('2023-11-01'),
    },
    {
      slug: 'save-kareemah-heart-surgery',
      title: 'Help Save the Life of Our Sister Kareemah',
      tagline:
        "Kareemah Opeyemi Abubakar has been diagnosed with Ebstein's Anomaly and urgently needs open-heart surgery costing ₦15,000,000. Help save her life.",
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.LIVE,
      goalNaira: 15_000_000,
      raisedNaira: 1_337_936,
      coverImages: ['/images/sister.jpg'],
      createdAt: new Date('2026-05-01'),
      bank: {
        accountNumber: '0237974197',
        bankCode: '058',
        bankName: 'GT Bank',
        accountName: 'Save Kareemah Abubakar Opeyemi',
      },
    },
    {
      slug: 'abu-hameedah-motorcycle',
      title: "A Father's Livelihood Disappeared Overnight",
      tagline:
        "Abu Hameedah's motorcycle — his sole means of providing for his pregnant wife and three daughters — was stolen just before Eid. Help us replace it and restore his family's stability.",
      causeType: CauseType.HUMANITARIAN,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.LIVE,
      goalNaira: 650_000,
      raisedNaira: 300_000,
      coverImages: ['/images/help.png'],
      createdAt: new Date('2026-05-15'),
      bank: {
        accountNumber: '9778827337',
        bankCode: '102',
        bankName: 'Titan Trust Bank',
        accountName: 'Sadaqah Abu Hameedah',
      },
    },
    {
      slug: 'emergency-csection-umm-hanifah',
      title: 'A Cry for Help for Umm Hanifah',
      tagline:
        'Umm Hanifah urgently needed a C-Section to safely deliver her baby. Her husband was injured in an accident while raising funds. Campaign completed — mother and child are safe.',
      causeType: CauseType.HEALTH,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.INDIVIDUAL,
      urgencyLevel: UrgencyLevel.EMERGENCY,
      status: CampaignStatus.COMPLETED,
      goalNaira: 300_000,
      raisedNaira: 300_000,
      coverImages: ['/images/maternal-health-faceless.png'],
      createdAt: new Date('2026-05-01'),
      completedAt: new Date('2026-05-30'),
      bank: {
        accountNumber: '9768373734',
        bankCode: '102',
        bankName: 'Titan Trust Bank',
        accountName: 'Support Umm Hanifah',
      },
    },
    {
      slug: 'gift-a-shoe-today',
      title: 'Gift a Shoe Today',
      tagline:
        'Many Almajiri children in Kano State walk barefoot daily on hot and rough roads. Join our campaign to donate 100 pairs of shoes and put a smile on a young face.',
      causeType: CauseType.HUMANITARIAN,
      givingType: GivingType.SADAQAH,
      recipientType: RecipientType.CHARITY,
      urgencyLevel: UrgencyLevel.NORMAL,
      status: CampaignStatus.LIVE,
      goalNaira: 200_000,
      raisedNaira: 20_000,
      coverImages: ['/images/get_a_shoe.jpg'],
      createdAt: new Date('2026-06-01'),
    },
  ];

  // ── Seed campaigns ─────────────────────────────────────────────────────────

  let donationIndex = 0;

  for (const seed of campaignSeeds) {
    const reviewedAt =
      seed.completedAt ?? (seed.status === CampaignStatus.LIVE ? new Date() : undefined);

    const campaign = await prisma.campaign.upsert({
      where: { slug: seed.slug },
      update: {},
      create: {
        slug: seed.slug,
        title: seed.title,
        tagline: seed.tagline,
        story: stories[seed.slug],
        causeType: seed.causeType,
        givingType: seed.givingType,
        isZakatEligible: false,
        goalAmountKobo: ngn(seed.goalNaira),
        currency: 'NGN',
        recipientType: seed.recipientType,
        urgencyLevel: seed.urgencyLevel,
        status: seed.status,
        coverImages: seed.coverImages,
        source: 'ADMIN',
        createdById: superAdmin.id,
        submittedById: superAdmin.id,
        submittedAt: seed.createdAt,
        reviewStartedAt: seed.createdAt,
        reviewedById: admin.id,
        reviewedAt,
        verifiedAt: reviewedAt,
        verifiedById: admin.id,
        endDate: seed.completedAt,
        createdAt: seed.createdAt,
      },
    });

    // Review log for this campaign
    await prisma.campaignReviewLog.createMany({
      data: [
        {
          campaignId: campaign.id,
          actorId: admin.id,
          action: ReviewAction.STARTED,
          fromStatus: CampaignStatus.PENDING_REVIEW,
          toStatus: CampaignStatus.UNDER_REVIEW,
          note: 'Review started by platform admin.',
          createdAt: seed.createdAt,
        },
        {
          campaignId: campaign.id,
          actorId: admin.id,
          action: ReviewAction.APPROVED,
          fromStatus: CampaignStatus.UNDER_REVIEW,
          toStatus: CampaignStatus.LIVE,
          note: 'Campaign verified and approved.',
          createdAt: reviewedAt ?? seed.createdAt,
        },
        ...(seed.status === CampaignStatus.COMPLETED
          ? [
              {
                campaignId: campaign.id,
                actorId: admin.id,
                action: ReviewAction.COMPLETED,
                fromStatus: CampaignStatus.LIVE,
                toStatus: CampaignStatus.COMPLETED,
                note: 'Campaign goal met and marked as completed.',
                createdAt: seed.completedAt ?? seed.createdAt,
              },
            ]
          : []),
      ],
      skipDuplicates: true,
    });

    // Donation representing historical raised amount
    if (seed.raisedNaira > 0) {
      donationIndex++;
      const ref = `SEED_HISTORICAL_${String(donationIndex).padStart(3, '0')}`;

      const existing = await prisma.donation.findUnique({ where: { gatewayReference: ref } });
      if (!existing) {
        await prisma.donation.create({
          data: {
            campaignId: campaign.id,
            donorId: null,
            amountKobo: ngn(seed.raisedNaira),
            netAmountKobo: ngn(seed.raisedNaira),
            feeCoveredKobo: BigInt(0),
            currency: 'NGN',
            paymentGateway: PaymentGateway.PAYSTACK,
            gatewayReference: ref,
            status: DonationStatus.SUCCESSFUL,
            donorName: 'Community Donors',
            donorEmail: null,
            message: 'Aggregated donations from the original campaign.',
            visibility: DonorVisibility.ANONYMOUS,
            createdAt: seed.createdAt,
            updatedAt: seed.completedAt ?? seed.createdAt,
          },
        });
      }
    }

    // Bank details
    if (seed.bank) {
      if (!ENCRYPTION_KEY) {
        throw new Error('ENCRYPTION_KEY env var is required to seed campaign bank details');
      }
      await prisma.campaignBankDetail.upsert({
        where: { campaignId: campaign.id },
        update: {},
        create: {
          campaignId: campaign.id,
          accountNumber: encrypt(seed.bank.accountNumber, ENCRYPTION_KEY),
          bankCode: seed.bank.bankCode,
          bankName: seed.bank.bankName,
          accountName: seed.bank.accountName,
        },
      });
    }

    // Milestones
    if (seed.milestones?.length) {
      for (const m of seed.milestones) {
        await prisma.campaignMilestone.createMany({
          data: {
            campaignId: campaign.id,
            label: m.label,
            targetKobo: ngn(m.targetNaira),
            reachedAt: m.reached ? (seed.completedAt ?? seed.createdAt) : null,
          },
          skipDuplicates: true,
        });
      }
    }

    console.log(`  ✅ ${seed.slug} [${seed.status}]`);
  }

  // ── Raised-amount top-ups (idempotent patches for existing installs) ─────────

  // 1000-quran-donation-rally: raised was ₦250k at initial seed, now ₦385k (+₦135k)
  const quranCampaign = await prisma.campaign.findUnique({
    where: { slug: '1000-quran-donation-rally' },
  });
  if (quranCampaign) {
    const topupRef = 'SEED_TOPUP_QURAN_001';
    const existingTopup = await prisma.donation.findUnique({
      where: { gatewayReference: topupRef },
    });
    if (!existingTopup) {
      await prisma.donation.create({
        data: {
          campaignId: quranCampaign.id,
          donorId: null,
          amountKobo: ngn(135_000),
          netAmountKobo: ngn(135_000),
          feeCoveredKobo: BigInt(0),
          currency: 'NGN',
          paymentGateway: PaymentGateway.PAYSTACK,
          gatewayReference: topupRef,
          status: DonationStatus.SUCCESSFUL,
          donorName: 'Community Donors',
          donorEmail: null,
          message: 'Additional aggregated donations from the original campaign.',
          visibility: DonorVisibility.ANONYMOUS,
          createdAt: new Date('2026-03-01'),
          updatedAt: new Date('2026-06-01'),
        },
      });
      console.log('  ✅ 1000-quran-donation-rally top-up applied (+₦135,000)');
    }
  }

  // ── Dev sample campaign (from dummy campaigner) ────────────────────────────

  const devCampaign = await prisma.campaign.upsert({
    where: { slug: 'help-rebuild-masjid-al-noor' },
    update: {},
    create: {
      slug: 'help-rebuild-masjid-al-noor',
      title: 'Help Rebuild Masjid Al-Noor',
      tagline:
        'Support the reconstruction of our community masjid after the fire destroyed a large portion of the prayer hall.',
      story:
        '<p>Assalamu Alaikum dear brothers and sisters. Masjid Al-Noor has been the heart of our community for over 30 years. Last month, a devastating fire destroyed a large portion of the prayer hall. We are seeking your generous donations to rebuild this sacred space where our children learn the Quran and our community gathers for Salah.</p><p>Your contribution, no matter how small, will be a sadaqah jariyah that benefits generations to come, insha Allah. Every kobo raised goes directly to construction costs.</p>',
      causeType: CauseType.MASJID,
      givingType: GivingType.SADAQAH,
      isZakatEligible: false,
      goalAmountKobo: ngn(50_000_000),
      currency: 'NGN',
      recipientType: RecipientType.CHARITY,
      location: 'Lagos, Nigeria',
      urgencyLevel: UrgencyLevel.HIGH,
      status: CampaignStatus.LIVE,
      coverImages: [],
      source: 'USER',
      createdById: campaigner.id,
      submittedById: campaigner.id,
      submittedAt: new Date(),
      verifiedAt: new Date(),
      verifiedById: admin.id,
    },
  });

  await prisma.campaignMilestone.createMany({
    data: [
      { campaignId: devCampaign.id, label: 'Foundation Repair', targetKobo: ngn(10_000_000) },
      { campaignId: devCampaign.id, label: 'Roof Reconstruction', targetKobo: ngn(25_000_000) },
      { campaignId: devCampaign.id, label: 'Interior Fittings', targetKobo: ngn(50_000_000) },
    ],
    skipDuplicates: true,
  });

  console.log(`  ✅ help-rebuild-masjid-al-noor [LIVE] (dev campaign)`);

  // ── Summary ────────────────────────────────────────────────────────────────

  console.log('\n🎉 Seed complete.\n');
  console.log('  Credentials:');
  console.log(`  Super Admin : superadmin@infaq.ng  /  SuperAdmin@123`);
  console.log(`  Admin       : admin@infaq.ng        /  Admin@123456`);
  console.log(`  Campaigner  : campaigner@infaq.ng   /  Campaigner@123`);
  console.log(`  Donor       : donor@infaq.ng         /  Donor@123456`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
