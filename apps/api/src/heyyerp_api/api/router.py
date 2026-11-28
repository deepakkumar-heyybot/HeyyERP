from fastapi import APIRouter

from heyyerp_api.admin.audit import router as admin_audit_router
from heyyerp_api.admin.portal_users import router as portal_users_router
from heyyerp_api.admin.roles import router as admin_roles_router
from heyyerp_api.admin.terminals import router as terminals_router
from heyyerp_api.admin.users import router as admin_users_router
from heyyerp_api.ai.api import router as ai_router
from heyyerp_api.api.health import router as health_router
from heyyerp_api.api.me import router as me_router
from heyyerp_api.business_rules.api import router as business_rules_router
from heyyerp_api.finance.accounts import router as accounts_router
from heyyerp_api.finance.assets import router as assets_router
from heyyerp_api.finance.bills import router as bills_router
from heyyerp_api.finance.consolidation import router as consolidation_router
from heyyerp_api.finance.costing import router as costing_router
from heyyerp_api.finance.export import router as finance_export_router
from heyyerp_api.finance.gst import router as gst_router
from heyyerp_api.finance.journals import router as journals_router
from heyyerp_api.finance.payments import router as payments_router
from heyyerp_api.finance.period import router as periods_router
from heyyerp_api.finance.receivables import router as receivables_router
from heyyerp_api.finance.tds import router as tds_router
from heyyerp_api.gsp.api import router as gsp_router
from heyyerp_api.hr.appraisals import router as appraisals_router
from heyyerp_api.hr.attachments import router as attachments_router
from heyyerp_api.hr.attendance import router as attendance_router
from heyyerp_api.hr.calendar import router as calendar_router
from heyyerp_api.hr.employees import router as employees_router
from heyyerp_api.hr.kaizen import router as kaizen_router
from heyyerp_api.hr.leave import router as leave_router
from heyyerp_api.hr.punches import router as punches_router
from heyyerp_api.inventory.counts import router as counts_router
from heyyerp_api.inventory.grn import router as grn_router
from heyyerp_api.inventory.issues import router as issues_router
from heyyerp_api.inventory.returns import router as returns_router
from heyyerp_api.inventory.stock import router as stock_router
from heyyerp_api.inventory.transfers import router as transfers_router
from heyyerp_api.labels.api import router as labels_router
from heyyerp_api.maintenance.breakdowns import router as breakdowns_router
from heyyerp_api.maintenance.pm import router as pm_router
from heyyerp_api.manufacturing.batches import router as batches_router
from heyyerp_api.manufacturing.compounds import router as compounds_router
from heyyerp_api.manufacturing.equipment import router as equipment_router
from heyyerp_api.manufacturing.mrp import router as mrp_router
from heyyerp_api.manufacturing.orders import router as work_orders_router
from heyyerp_api.manufacturing.shopfloor import router as shopfloor_router
from heyyerp_api.manufacturing.voice import router as voice_router
from heyyerp_api.masters.org import router as org_router
from heyyerp_api.masters.parties import router as parties_router
from heyyerp_api.masters.reference import router as reference_router
from heyyerp_api.notify.api import router as notifications_router
from heyyerp_api.portal.api import router as portal_router
from heyyerp_api.procurement.cash import router as cash_router
from heyyerp_api.procurement.indents import router as indents_router
from heyyerp_api.procurement.orders import router as orders_router
from heyyerp_api.procurement.ratings import router as ratings_router
from heyyerp_api.procurement.rfq import router as rfq_router
from heyyerp_api.product.bom import router as bom_router
from heyyerp_api.product.items import router as items_router
from heyyerp_api.product.routes import router as routes_router
from heyyerp_api.quality.holds import router as holds_router
from heyyerp_api.quality.inspections import router as inspections_router
from heyyerp_api.quality.instruments import router as instruments_router
from heyyerp_api.quality.ncr import router as ncr_router
from heyyerp_api.quality.ppap import router as ppap_router
from heyyerp_api.quality.spc import router as spc_router
from heyyerp_api.reports.api import router as reports_router
from heyyerp_api.sales.challans import router as challans_router
from heyyerp_api.sales.dispatch import router as dispatch_router
from heyyerp_api.sales.imports import router as sched_imports_router
from heyyerp_api.sales.interunit import router as interunit_router
from heyyerp_api.sales.invoice_print import router as invoice_print_router
from heyyerp_api.sales.invoices import router as invoices_router
from heyyerp_api.sales.mailbox import router as mailbox_router
from heyyerp_api.sales.orders import router as sales_orders_router
from heyyerp_api.sales.pricing import router as pricing_router
from heyyerp_api.sales.quotes import router as quotes_router
from heyyerp_api.sales.scrap import router as scrap_router
from heyyerp_api.workflow.api import router as approvals_router
from heyyerp_api.workflow.delegation import router as delegation_router
from heyyerp_api.workflow.links_api import router as approval_links_router
from heyyerp_api.workflow.rules import router as approval_rules_router

api_router = APIRouter()
api_router.include_router(health_router)
api_router.include_router(me_router)
api_router.include_router(org_router)
api_router.include_router(reference_router)
api_router.include_router(parties_router)
api_router.include_router(admin_users_router)
api_router.include_router(admin_roles_router)
api_router.include_router(admin_audit_router)
api_router.include_router(delegation_router)  # before /approvals/{id}
api_router.include_router(approvals_router)
api_router.include_router(approval_rules_router)
api_router.include_router(business_rules_router)
api_router.include_router(items_router)
api_router.include_router(routes_router)
api_router.include_router(bom_router)
api_router.include_router(indents_router)
api_router.include_router(rfq_router)
api_router.include_router(orders_router)
api_router.include_router(grn_router)
api_router.include_router(returns_router)
api_router.include_router(labels_router)
api_router.include_router(mrp_router)
api_router.include_router(ratings_router)
api_router.include_router(cash_router)
api_router.include_router(mailbox_router)
api_router.include_router(terminals_router)
api_router.include_router(ai_router)
api_router.include_router(ppap_router)
api_router.include_router(spc_router)
api_router.include_router(voice_router)
api_router.include_router(portal_router)
api_router.include_router(portal_users_router)
api_router.include_router(stock_router)
api_router.include_router(issues_router)
api_router.include_router(transfers_router)
api_router.include_router(counts_router)
api_router.include_router(compounds_router)
api_router.include_router(batches_router)
api_router.include_router(equipment_router)
api_router.include_router(work_orders_router)
api_router.include_router(shopfloor_router)
api_router.include_router(inspections_router)
api_router.include_router(instruments_router)
api_router.include_router(holds_router)
api_router.include_router(ncr_router)
api_router.include_router(pricing_router)
api_router.include_router(sales_orders_router)
api_router.include_router(quotes_router)
api_router.include_router(sched_imports_router)
api_router.include_router(dispatch_router)
api_router.include_router(invoices_router)
api_router.include_router(challans_router)
api_router.include_router(scrap_router)
api_router.include_router(interunit_router)
api_router.include_router(accounts_router)
api_router.include_router(journals_router)
api_router.include_router(periods_router)
api_router.include_router(bills_router)
api_router.include_router(payments_router)
api_router.include_router(receivables_router)
api_router.include_router(gst_router)
api_router.include_router(costing_router)
api_router.include_router(assets_router)
api_router.include_router(consolidation_router)
api_router.include_router(pm_router)
api_router.include_router(breakdowns_router)
api_router.include_router(employees_router)
api_router.include_router(leave_router)
api_router.include_router(attendance_router)
api_router.include_router(punches_router)
api_router.include_router(finance_export_router)
api_router.include_router(appraisals_router)
api_router.include_router(kaizen_router)
api_router.include_router(calendar_router)
api_router.include_router(attachments_router)
api_router.include_router(reports_router)
api_router.include_router(notifications_router)
api_router.include_router(gsp_router)
api_router.include_router(approval_links_router)
api_router.include_router(invoice_print_router)
api_router.include_router(tds_router)
