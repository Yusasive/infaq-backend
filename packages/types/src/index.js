"use strict";
// ─── Enums ────────────────────────────────────────────────────────────────────
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmailJobType = exports.WithdrawalStatus = exports.RecurringStatus = exports.RecurringFreq = exports.PaymentGateway = exports.DonorVisibility = exports.DonationStatus = exports.ReviewAction = exports.UrgencyLevel = exports.RecipientType = exports.GivingType = exports.CauseType = exports.CampaignStatus = exports.UserRole = void 0;
var UserRole;
(function (UserRole) {
    UserRole["DONOR"] = "DONOR";
    UserRole["ADMIN"] = "ADMIN";
    UserRole["SUPER_ADMIN"] = "SUPER_ADMIN";
})(UserRole || (exports.UserRole = UserRole = {}));
var CampaignStatus;
(function (CampaignStatus) {
    CampaignStatus["DRAFT"] = "DRAFT";
    CampaignStatus["PENDING_REVIEW"] = "PENDING_REVIEW";
    CampaignStatus["UNDER_REVIEW"] = "UNDER_REVIEW";
    CampaignStatus["LIVE"] = "LIVE";
    CampaignStatus["PAUSED"] = "PAUSED";
    CampaignStatus["COMPLETED"] = "COMPLETED";
    CampaignStatus["REJECTED"] = "REJECTED";
    CampaignStatus["ARCHIVED"] = "ARCHIVED";
})(CampaignStatus || (exports.CampaignStatus = CampaignStatus = {}));
var CauseType;
(function (CauseType) {
    CauseType["HEALTH"] = "HEALTH";
    CauseType["EDUCATION"] = "EDUCATION";
    CauseType["HUMANITARIAN"] = "HUMANITARIAN";
    CauseType["ORPHAN"] = "ORPHAN";
    CauseType["MASJID"] = "MASJID";
    CauseType["EMERGENCY"] = "EMERGENCY";
    CauseType["OTHER"] = "OTHER";
})(CauseType || (exports.CauseType = CauseType = {}));
var GivingType;
(function (GivingType) {
    GivingType["INFAQ"] = "INFAQ";
    GivingType["SADAQAH"] = "SADAQAH";
    GivingType["ZAKAT_ELIGIBLE"] = "ZAKAT_ELIGIBLE";
})(GivingType || (exports.GivingType = GivingType = {}));
var RecipientType;
(function (RecipientType) {
    RecipientType["CHARITY"] = "CHARITY";
    RecipientType["ORGANISATION"] = "ORGANISATION";
    RecipientType["INDIVIDUAL"] = "INDIVIDUAL";
})(RecipientType || (exports.RecipientType = RecipientType = {}));
var UrgencyLevel;
(function (UrgencyLevel) {
    UrgencyLevel["NORMAL"] = "NORMAL";
    UrgencyLevel["HIGH"] = "HIGH";
    UrgencyLevel["EMERGENCY"] = "EMERGENCY";
})(UrgencyLevel || (exports.UrgencyLevel = UrgencyLevel = {}));
var ReviewAction;
(function (ReviewAction) {
    ReviewAction["STARTED"] = "STARTED";
    ReviewAction["APPROVED"] = "APPROVED";
    ReviewAction["REJECTED"] = "REJECTED";
    ReviewAction["PAUSED"] = "PAUSED";
    ReviewAction["RESUMED"] = "RESUMED";
    ReviewAction["ARCHIVED"] = "ARCHIVED";
})(ReviewAction || (exports.ReviewAction = ReviewAction = {}));
var DonationStatus;
(function (DonationStatus) {
    DonationStatus["PENDING"] = "PENDING";
    DonationStatus["SUCCESSFUL"] = "SUCCESSFUL";
    DonationStatus["FAILED"] = "FAILED";
    DonationStatus["REFUNDED"] = "REFUNDED";
})(DonationStatus || (exports.DonationStatus = DonationStatus = {}));
var DonorVisibility;
(function (DonorVisibility) {
    DonorVisibility["PUBLIC_ALL"] = "PUBLIC_ALL";
    DonorVisibility["PUBLIC_NAME_ONLY"] = "PUBLIC_NAME_ONLY";
    DonorVisibility["ANONYMOUS"] = "ANONYMOUS";
})(DonorVisibility || (exports.DonorVisibility = DonorVisibility = {}));
var PaymentGateway;
(function (PaymentGateway) {
    PaymentGateway["PAYSTACK"] = "PAYSTACK";
})(PaymentGateway || (exports.PaymentGateway = PaymentGateway = {}));
var RecurringFreq;
(function (RecurringFreq) {
    RecurringFreq["WEEKLY"] = "WEEKLY";
    RecurringFreq["MONTHLY"] = "MONTHLY";
})(RecurringFreq || (exports.RecurringFreq = RecurringFreq = {}));
var RecurringStatus;
(function (RecurringStatus) {
    RecurringStatus["ACTIVE"] = "ACTIVE";
    RecurringStatus["PAUSED"] = "PAUSED";
    RecurringStatus["CANCELLED"] = "CANCELLED";
})(RecurringStatus || (exports.RecurringStatus = RecurringStatus = {}));
var WithdrawalStatus;
(function (WithdrawalStatus) {
    WithdrawalStatus["PENDING"] = "PENDING";
    WithdrawalStatus["APPROVED"] = "APPROVED";
    WithdrawalStatus["REJECTED"] = "REJECTED";
    WithdrawalStatus["DISBURSED"] = "DISBURSED";
    WithdrawalStatus["FAILED"] = "FAILED";
})(WithdrawalStatus || (exports.WithdrawalStatus = WithdrawalStatus = {}));
// ─── Email Job Types ───────────────────────────────────────────────────────────
var EmailJobType;
(function (EmailJobType) {
    EmailJobType["DONATION_RECEIPT"] = "DONATION_RECEIPT";
    EmailJobType["CAMPAIGN_SUBMITTED"] = "CAMPAIGN_SUBMITTED";
    EmailJobType["CAMPAIGN_UNDER_REVIEW"] = "CAMPAIGN_UNDER_REVIEW";
    EmailJobType["CAMPAIGN_APPROVED"] = "CAMPAIGN_APPROVED";
    EmailJobType["CAMPAIGN_REJECTED"] = "CAMPAIGN_REJECTED";
    EmailJobType["CAMPAIGN_RESUBMITTED"] = "CAMPAIGN_RESUBMITTED";
    EmailJobType["CAMPAIGN_UPDATE"] = "CAMPAIGN_UPDATE";
    EmailJobType["RECURRING_CONFIRMED"] = "RECURRING_CONFIRMED";
    EmailJobType["RECURRING_CHARGE"] = "RECURRING_CHARGE";
    EmailJobType["EMAIL_VERIFICATION"] = "EMAIL_VERIFICATION";
    EmailJobType["PASSWORD_RESET"] = "PASSWORD_RESET";
    EmailJobType["WITHDRAWAL_REQUESTED"] = "WITHDRAWAL_REQUESTED";
    EmailJobType["WITHDRAWAL_REJECTED"] = "WITHDRAWAL_REJECTED";
})(EmailJobType || (exports.EmailJobType = EmailJobType = {}));
//# sourceMappingURL=index.js.map