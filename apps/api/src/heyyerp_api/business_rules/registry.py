"""The V-Rub business rules (BRD section 6.1) as typed settings.

Pure data and validation, no database. Each rule keeps the BRD's key so the BRD, the prototype
and the API speak the same names. A value is stored per tenant in business_setting and changed
by an administrator without a release (BRD BR-11); when none is stored the default below is
the answer V-Rub gave. Rules V-Rub has not answered yet default to None ("awaiting decision")
and are not enforced until someone sets them.
"""

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

Kind = Literal["bool", "int", "decimal", "enum"]


@dataclass(frozen=True)
class SettingDef:
    key: str
    kind: Kind
    default: Any
    description: str
    rule: str  # BRD rule id, e.g. RULE-01
    awaiting: bool = False  # V-Rub has not decided yet; None means "not enforced"
    nullable: bool = False
    minimum: int | None = None
    maximum: int | None = None
    options: tuple[str, ...] = ()
    admin_only: bool = False  # hidden from everyone but the system administrator


SETTINGS: tuple[SettingDef, ...] = (
    SettingDef("grnTolPct", "int", 10, "Excess receipt allowed over the pending PO quantity (%)",
               "RULE-01", minimum=0, maximum=100),
    SettingDef("priceTolPct", "int", 0, "PO versus invoice price difference tolerated (%)",
               "RULE-02", minimum=0, maximum=100),
    SettingDef("requireIndent", "bool", False, "A purchase order must come from an approved indent",
               "RULE-03"),
    SettingDef("cashLimit", "decimal", None, "Cash purchase limit per bill; empty means no limit",
               "RULE-04", awaiting=True, nullable=True, minimum=0),
    SettingDef("minQuotes", "int", None, "Minimum quotations before a purchase order; empty means "
               "not enforced", "RULE-05", awaiting=True, nullable=True, minimum=0, maximum=10),
    SettingDef("valuation", "enum", "FIFO", "Stock valuation method", "RULE-06",
               options=("FIFO",)),
    SettingDef("negativeStock", "bool", False, "Allow stock to go below zero", "RULE-07"),
    SettingDef("issueRule", "enum", "FEFO", "Which lot is issued first", "RULE-08",
               options=("FEFO", "FIFO")),
    SettingDef("countFreq", "enum", "MONTHLY", "Physical stock count frequency", "RULE-09",
               options=("WEEKLY", "MONTHLY", "QUARTERLY")),
    SettingDef("marginMD", "decimal", None, "Quote margin (%) above which the MD must approve; "
               "empty means not enforced", "RULE-10", awaiting=True, nullable=True, minimum=0,
               maximum=100),
    SettingDef("schedFormat", "enum", "EXCEL_AND_EMAIL", "How OEM delivery schedules arrive",
               "RULE-11", options=("EXCEL", "EMAIL", "EXCEL_AND_EMAIL")),
    SettingDef("prodReporting", "enum", "PER_SHIFT", "How production is reported", "RULE-12",
               options=("PER_SHIFT", "DAILY")),
    SettingDef("consumption", "enum", "ACTUAL_ISSUE", "Material consumption: issued against the "
               "batch or work order (no backflush)", "RULE-13",
               options=("ACTUAL_ISSUE", "BACKFLUSH")),
    SettingDef("interUnit", "bool", True, "Inter-plant transfers raise an inter-unit invoice and "
               "e-way bill (separate GSTINs)", "RULE-14"),
    SettingDef("lockDay", "int", 0, "Day of the month postings lock; 0 means the last day",
               "RULE-15", minimum=0, maximum=28),
    SettingDef("prodLockExtraDays", "int", 1, "Days into the next month production postings stay "
               "open", "RULE-15", minimum=0, maximum=10),
    SettingDef("appraisal", "enum", "YEARLY", "Appraisal cycle", "RULE-16",
               options=("YEARLY", "HALF_YEARLY")),
    SettingDef("language", "enum", "EN", "User interface language", "RULE-17", options=("EN",)),
    # Not numbered in the BRD: stated as defaults in use for unanswered questions.
    # Security. Only the system administrator sees or changes this one (not shown to anyone else).
    SettingDef("mfaForAll", "bool", False, "Require the authenticator code from everyone who signs "
               "in with a password. On: each person without it must set it up at their next "
               "sign-in. Off: only Admin, MD, Accounts and anyone with money rights. "
               "Shop-floor PIN and SMS sign-ins are not affected.", "DEFAULT", admin_only=True),
    SettingDef("creditLimitBlock", "bool", False, "Block (not just warn) when a customer is over "
               "the credit limit", "DEFAULT"),
    # Costing: each company chooses how finished goods and cost of sales are valued and booked.
    SettingDef("costMethod", "enum", "ACTUAL", "Finished goods cost: ACTUAL (material issued plus "
               "overhead) or STANDARD (the item's standard cost; the difference goes to production "
               "variance)", "DEFAULT", options=("ACTUAL", "STANDARD")),
    SettingDef("overheadPct", "decimal", "0.00", "Conversion cost added to the material cost of "
               "a production lot (% of material cost)", "DEFAULT", minimum=0, maximum=500),
    SettingDef("cogsTiming", "enum", "ON_DISPATCH", "When cost of sales is booked: when the goods "
               "are dispatched or when the invoice is raised", "DEFAULT",
               options=("ON_DISPATCH", "ON_INVOICE")),
    SettingDef("productionPosting", "bool", True, "Book production to the accounts (raw material "
               "to work in progress to finished goods) in plants that have a chart", "DEFAULT"),
    SettingDef("pmDueSoonDays", "int", 7, "Days before a preventive maintenance falls due that "
               "it is flagged as due soon", "DEFAULT", minimum=0, maximum=90),
    SettingDef("depreciationConvention", "enum", "PRO_RATA_DAYS", "From when an asset is "
               "depreciated: "
               "the day it is put to use (PRO_RATA_DAYS), the whole month it was put to use "
               "(FULL_MONTH) or the month after (NEXT_MONTH)", "DEFAULT",
               options=("PRO_RATA_DAYS", "FULL_MONTH", "NEXT_MONTH")),
    SettingDef("aiAssistant", "bool", False, "Allow the AI copilot and document reading: "
               "questions, report rows and uploaded documents go to the AI provider",
               "DEFAULT"),
    SettingDef("aiDailyQuestions", "int", 50, "Copilot questions a person may ask in a day",
               "DEFAULT", minimum=1, maximum=500),
    SettingDef("nearExpiryDays", "int", 15, "Tell the stores about lots expiring within this "
               "many days (0 switches the alert off)", "DEFAULT", minimum=0, maximum=365),
    SettingDef("bulkApproveLimit", "decimal", "50000", "Items below this amount may be approved "
               "together (0 switches bulk approval off)", "DEFAULT", minimum=0),
    SettingDef("mrpHorizonDays", "int", 30, "Material planning looks this many days ahead",
               "DEFAULT", minimum=1, maximum=365),
    SettingDef("mrpSafetyStock", "bool", True, "Material planning keeps each item's reorder level "
               "as safety stock", "DEFAULT"),
    SettingDef("ratingWindowDays", "int", 365, "Vendor rating looks at orders of this many days",
               "DEFAULT", minimum=30, maximum=1830),
    SettingDef("ratingGraceDays", "int", 0, "Days after the due date a delivery still counts as "
               "on time", "DEFAULT", minimum=0, maximum=30),
    SettingDef("ratingQualityWeight", "int", 40, "Weight of quality in the vendor score",
               "DEFAULT", minimum=0, maximum=100),
    SettingDef("ratingDeliveryWeight", "int", 40, "Weight of on-time delivery in the vendor score",
               "DEFAULT", minimum=0, maximum=100),
    SettingDef("ratingPriceWeight", "int", 20, "Weight of price in the vendor score", "DEFAULT",
               minimum=0, maximum=100),
    SettingDef("labelWidthMm", "int", 100, "Barcode label width in millimetres", "DEFAULT",
               minimum=50, maximum=150),
    SettingDef("labelHeightMm", "int", 50, "Barcode label height in millimetres", "DEFAULT",
               minimum=40, maximum=150),
    SettingDef("labelDpi", "int", 203, "Label printer resolution (Zebra: usually 203 or 300)",
               "DEFAULT", minimum=150, maximum=600),
    SettingDef("scanIssueOrder", "enum", "ENFORCE", "Issuing a scanned lot: ENFORCE the issue "
               "rule (an earlier lot must go first) or let the storekeeper take ANY usable lot",
               "DEFAULT", options=("ENFORCE", "ANY")),
    SettingDef("assetDisposalApproval", "enum", "SALE", "Which asset disposals need approval "
               "first: SALE (sold for money), ALL (also scrapped for nothing) or OFF",
               "DEFAULT", options=("SALE", "ALL", "OFF")),
    SettingDef("depreciationLateBooking", "enum", "REFUSE", "Depreciation of a month whose "
               "posting date has passed: REFUSE it (a closed month stays closed) or "
               "BOOK_IN_CURRENT_MONTH (booked now, with the month named in the narration)",
               "DEFAULT", options=("REFUSE", "BOOK_IN_CURRENT_MONTH")),
    SettingDef("leaveYearStartMonth", "int", 1, "Month the leave year starts (1 = January, 4 = "
               "April, with the financial year)", "DEFAULT", minimum=1, maximum=12),
    SettingDef("attendanceMaxShiftHours", "int", 16, "Punches within this many hours of the first "
               "one belong to the same working day", "DEFAULT", minimum=4, maximum=23),
    SettingDef("leaveCountSundays", "bool", False, "Sundays inside a leave count as leave days",
               "DEFAULT"),
    SettingDef("leaveHolidaysCount", "bool", False, "Company holidays inside a leave count as "
               "leave days (off: they do not)", "DEFAULT"),
    SettingDef("leaveAccrual", "enum", "YEARLY", "How leave is earned: the whole year's days at "
               "the start (YEARLY) or one twelfth each month (MONTHLY); a leave type can choose "
               "its own", "DEFAULT", options=("YEARLY", "MONTHLY")),
    SettingDef("appraisalMaxScore", "int", 5, "Highest score an appraisal can be given",
               "DEFAULT", minimum=1, maximum=100),
    SettingDef("kaizenMaxScore", "int", 10, "Highest score a kaizen evaluation can give",
               "DEFAULT", minimum=1, maximum=100),
    SettingDef("itHalfRateDays", "int", 180, "Income-tax book: an asset used for fewer than this "
               "many days in the year it was bought gets half the rate that year (0 switches "
               "the rule off)", "DEFAULT", minimum=0, maximum=366),
    SettingDef("transferScheme", "enum", "SALE_AND_PURCHASE", "How an inter-plant transfer is "
               "booked: as a sale by the sending plant (SALE_AND_PURCHASE) or as a plain "
               "inventory transfer at cost (AT_COST)", "DEFAULT",
               options=("SALE_AND_PURCHASE", "AT_COST")),
    SettingDef("scrapGstRate", "decimal", "0.00", "GST rate (%) on scrap sales; 0 means no GST "
               "is charged", "DEFAULT", minimum=0, maximum=28),
    SettingDef("scrapAmountIncludesGst", "bool", False, "The amount of a scrap sale already "
               "includes the GST (off: GST is added on top)", "DEFAULT"),
    SettingDef("costMachineLabour", "bool", True, "Add machine time and labour (from the "
               "machines' hourly rates and the shift entries) to the cost of finished goods",
               "DEFAULT"),
    SettingDef("kaizenRewardPct", "decimal", "0.00", "Reward for an approved kaizen, as % of its "
               "verified saving; 0 means no reward scheme", "DEFAULT", minimum=0, maximum=100),
    SettingDef("kaizenRewardMax", "decimal", None, "Most a single kaizen reward can be; empty "
               "means no limit", "DEFAULT", nullable=True, minimum=0),
    SettingDef("attachmentMaxKb", "int", 2048, "Largest file that can be attached to a record "
               "(KB)", "DEFAULT", minimum=50, maximum=10240),
    SettingDef("notifyEmail", "bool", True, "Send e-mail notifications (approvals, reminders)",
               "DEFAULT"),
    SettingDef("notifyWhatsapp", "bool", False, "Send WhatsApp notifications (second reminder, "
               "escalation)", "DEFAULT"),
    SettingDef("notifyMaxAttempts", "int", 5, "Times a notification is tried before it is marked "
               "failed", "DEFAULT", minimum=1, maximum=20),
    SettingDef("eInvoice", "enum", "OFF", "E-invoice (IRN) through the GST provider: OFF (numbers "
               "are recorded by hand), MANUAL (a person generates it) or AUTO (queued when the "
               "invoice is raised, for customers with a GSTIN)", "DEFAULT",
               options=("OFF", "MANUAL", "AUTO")),
    SettingDef("ewbThreshold", "decimal", "50000.00", "Consignment value above which an e-way "
               "bill is expected (shown as a reminder)", "DEFAULT", minimum=0),
    SettingDef("gspMaxAttempts", "int", 5, "Times a call to the GST provider is tried before it "
               "is marked failed", "DEFAULT", minimum=1, maximum=20),
    SettingDef("approvalByLink", "bool", False, "Approvers may approve or reject from the link in "
               "an e-mail or WhatsApp message, once (administrator, MD and accounts roles, which "
               "need a second factor, never get one)", "DEFAULT"),
    SettingDef("approvalLinkHours", "int", 48, "Hours an approval link works", "DEFAULT",
               minimum=1, maximum=720),
    SettingDef("approvalLinkMaxAmount", "decimal", "50000.00", "Largest amount that can be "
               "decided from a link; larger ones need a sign-in", "DEFAULT", minimum=0),
    SettingDef("delegationMaxDays", "int", 30, "Longest period for which a person may hand their "
               "approvals to someone else", "DEFAULT", minimum=1, maximum=365),
    SettingDef("shiftAlertAfterMinutes", "int", 30, "Minutes after a shift ends (and its grace "
               "time) before planners are told that machines have no production entry; 0 switches "
               "the alert off", "DEFAULT", minimum=0, maximum=720),
    SettingDef("invoiceCopies", "enum", "ONE", "Copies printed on a tax invoice: ONE, or THREE "
               "(Original for recipient, Duplicate for transporter, Triplicate for supplier)",
               "DEFAULT", options=("ONE", "THREE")),
    SettingDef("salvageMaxPct", "int", 5, "Residual value allowed on an asset, as % of its cost "
               "(the Companies Act schedule assumes 5)", "DEFAULT", minimum=0, maximum=100),
    SettingDef("msmePayDays", "int", 45, "Days within which MSME vendors must be paid", "DEFAULT",
               minimum=1, maximum=365),
)

BY_KEY: dict[str, SettingDef] = {s.key: s for s in SETTINGS}


def validate(definition: SettingDef, raw: Any) -> Any:
    """Return the value to store, or raise ValueError with a message for the user.

    Booleans must be real booleans (no "true" strings); decimals are kept as exact strings.
    """
    if raw is None:
        if definition.nullable:
            return None
        raise ValueError(f"{definition.key} cannot be empty")
    if definition.kind == "bool":
        if not isinstance(raw, bool):
            raise ValueError(f"{definition.key} must be true or false")
        return raw
    if definition.kind == "enum":
        if raw not in definition.options:
            raise ValueError(f"{definition.key} must be one of {', '.join(definition.options)}")
        return raw
    if definition.kind == "int":
        if isinstance(raw, bool) or not isinstance(raw, int):
            raise ValueError(f"{definition.key} must be a whole number")
        number: Decimal | int = raw
    else:
        if isinstance(raw, bool) or not isinstance(raw, int | float | str):
            raise ValueError(f"{definition.key} must be a number")
        try:
            number = Decimal(str(raw))
        except InvalidOperation as exc:
            raise ValueError(f"{definition.key} must be a number") from exc
        if not number.is_finite() or number != number.quantize(Decimal("0.01")):
            raise ValueError(f"{definition.key} must be a number with at most 2 decimals")
    if definition.minimum is not None and number < definition.minimum:
        raise ValueError(f"{definition.key} must be at least {definition.minimum}")
    if definition.maximum is not None and number > definition.maximum:
        raise ValueError(f"{definition.key} must be at most {definition.maximum}")
    return raw if definition.kind == "int" else format(number, "f")
