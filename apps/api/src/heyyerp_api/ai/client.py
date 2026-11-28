"""The one place that talks to the AI provider.

Business data leaves the system only when both locks are open: the server has
`AI_PROVIDER=anthropic` with a key, and the company has switched on the rule `aiAssistant`. The BRD
asks for data to stay in India (9.4), so the company must accept where the provider processes it
before switching it on. Requests ask for the provider's own fallback model when a safety check
declines.
"""

from typing import Any

import anthropic
from fastapi import HTTPException, status

from heyyerp_api.business_rules import service as rules
from heyyerp_api.config import get_settings
from heyyerp_api.masters.common import Ctx

BETAS = ["server-side-fallback-2026-07-01"]
override: dict[str, Any] = {}  # tests put a transport here instead of the network


def client() -> anthropic.AsyncAnthropic:
    settings = get_settings()
    if "transport" in override:
        return anthropic.AsyncAnthropic(
            api_key="test-key", max_retries=1,
            http_client=anthropic.DefaultAsyncHttpxClient(transport=override["transport"]))
    if settings.ai_provider != "anthropic" or not settings.anthropic_api_key:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                            "The AI assistant is not set up on the server")
    return anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key, timeout=90, max_retries=2)


async def allowed_client(ctx: Ctx) -> anthropic.AsyncAnthropic:
    if not await rules.get_value(ctx, "aiAssistant"):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "The AI assistant is switched off for this company")
    return client()


def provider_failed(exc: Exception) -> HTTPException:
    """What the user is told; the provider's own message stays in the server log."""
    if isinstance(exc, anthropic.RateLimitError):
        return HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                             "The AI service is busy; try again in a minute")
    return HTTPException(status.HTTP_502_BAD_GATEWAY,
                         "The AI service could not answer; try again later")
