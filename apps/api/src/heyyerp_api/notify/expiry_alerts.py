"""Near-expiry alerts for stock (BRD FR-INV-10).

Once a day for each plant, the people who issue its stock are told which lots with stock on hand
expire within the company's `nearExpiryDays` (0 switches the alert off), soonest first. Lots
already expired are not repeated here; they show in the expiring-stock list.
"""

from datetime import UTC, datetime, timedelta, timezone
from uuid import NAMESPACE_OID, uuid5

from heyyerp_api.business_rules import service as rules
from heyyerp_api.masters.common import Ctx, rows
from heyyerp_api.notify.queue import queue

IST = timezone(timedelta(hours=5, minutes=30))
SHOWN = 20


async def run(ctx: Ctx) -> dict[str, int]:
    days = int(await rules.get_value(ctx, "nearExpiryDays"))
    if days <= 0:
        return {"expiry_alerts": 0}
    today = datetime.now(UTC).astimezone(IST).date()
    found = await rows(
        ctx, "SELECT b.unit_id, u.name AS plant, t.lot_no, i.code AS item, s.code AS store, "
        "t.expiry_at, b.quantity_on_hand AS quantity FROM erp.stock_balance b JOIN erp.lot t ON "
        "t.lot_id = b.lot_id JOIN erp.item i ON i.item_id = b.item_id JOIN erp.store s ON "
        "s.store_id = b.store_id JOIN erp.unit u ON u.unit_id = b.unit_id WHERE "
        "b.quantity_on_hand > 0 AND t.status IN ('AVAILABLE', 'QA_HOLD') AND t.expiry_at > now() "
        "AND t.expiry_at <= now() + make_interval(days => :d) ORDER BY t.expiry_at, t.lot_no",
        {"d": days})
    told = 0
    for unit in dict.fromkeys(f["unit_id"] for f in found):
        mine = [f for f in found if f["unit_id"] == unit]
        people = [r["user_id"] for r in await rows(
            ctx, "SELECT u.user_id FROM erp.app_user u JOIN erp.role_permission rp ON "
            "rp.role_id = u.role_id JOIN erp.permission p ON p.permission_id = rp.permission_id "
            "WHERE u.status = 'ACTIVE' AND p.code = 'inv.issue' AND (NOT EXISTS (SELECT 1 FROM "
            "erp.user_unit_scope s WHERE s.user_id = u.user_id) OR EXISTS (SELECT 1 FROM "
            "erp.user_unit_scope s WHERE s.user_id = u.user_id AND s.unit_id = :unit))",
            {"unit": unit})]
        if not people:
            continue
        lines = [f"{f['item']} lot {f['lot_no']} in {f['store']}: {f['quantity']} expires "
                 f"{f['expiry_at'].astimezone(IST):%d-%m-%Y}" for f in mine[:SHOWN]]
        if len(mine) > SHOWN:
            lines.append(f"and {len(mine) - SHOWN} more")
        told += await queue(
            ctx, people, f"STOCK_NEAR_EXPIRY:{today.isoformat()}", "stock",
            uuid5(NAMESPACE_OID, f"expiry|{unit}|{today}"),
            {"plant": mine[0]["plant"], "count": len(mine), "days": days, "lines": lines})
    return {"expiry_alerts": told}
