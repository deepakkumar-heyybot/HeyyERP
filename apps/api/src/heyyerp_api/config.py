from functools import lru_cache
from uuid import UUID

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "heyyERP API"
    app_env: str = "local"
    api_v1_prefix: str = "/api/v1"
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/heyyerp"
    db_pool_size: int = Field(default=5, ge=1, le=50)
    db_max_overflow: int = Field(default=10, ge=0, le=100)
    log_level: str = "INFO"
    auth_base_url: str = "http://localhost:3001"
    # How long to wait for the auth service's answer. It reads the database, which can be far away.
    # A service that is not there at all is still noticed within 5 seconds.
    auth_timeout_seconds: float = Field(default=20, gt=0, le=120)
    web_base_url: str = "http://localhost:5173"
    # Owner-role URL used only by Alembic (never by the API itself).
    migration_database_url: str | None = None
    required_org_slug: str = "v-rub-suspensions"
    # Shared with the auth service so an administrator can add people and reset passwords.
    auth_internal_token: str | None = None
    # Turn on only if the company's Microsoft or Google sign-in itself enforces a second factor.
    sso_satisfies_mfa: bool = False
    # Better Auth organization slug -> ERP tenant_id. Set as JSON, e.g.
    # ORG_TENANT_MAP={"v-rub-suspensions":"<tenant uuid>"}.
    # ponytail: static map; move to a DB mapping once a second tenant onboards.
    org_tenant_map: dict[str, UUID] = Field(default_factory=dict)
    # 32 random bytes, base64. Encrypts bank account numbers; the same key for everyone who shares
    # a database. Without it the features that store such values answer 503.
    data_encryption_key: str | None = None
    # The AI assistant: "off" or "anthropic". Business data goes to the provider only when this
    # is set AND the company switches on the rule aiAssistant.
    ai_provider: str = "off"
    anthropic_api_key: str | None = None
    ai_model: str = "claude-opus-5-5"
    # The sales mailbox watched for customer schedules: "off" or "imap".
    mailbox_provider: str = "off"
    imap_host: str | None = None
    imap_port: int = 993
    imap_user: str | None = None
    imap_password: str | None = None
    imap_folder: str = "INBOX"
    # Notifications and background jobs. "console" only logs (development and tests); the real
    # senders need their credentials here, never in the database.
    mail_provider: str = "console"  # console or smtp
    smtp_host: str | None = None
    smtp_port: int = 465
    smtp_user: str | None = None
    smtp_password: str | None = None
    mail_from: str = "HeyyERP <noreply@heyybot.com>"
    whatsapp_provider: str = "console"  # console or cloud (WhatsApp Business Cloud API)
    whatsapp_token: str | None = None
    whatsapp_phone_number_id: str | None = None
    whatsapp_template: str = "heyyerp_alert"  # an approved template with two text variables
    whatsapp_template_language: str = "en"
    # GST service provider (e-invoice and e-way bill). "mock" makes test numbers and is refused in
    # production; "http" posts the standard e-invoice JSON to the provider's own URLs.
    gsp_provider: str = "mock"
    gsp_base_url: str | None = None
    gsp_irn_path: str = "/einvoice/generate"
    gsp_irn_cancel_path: str = "/einvoice/cancel"
    gsp_ewb_path: str = "/ewaybill/generate"
    gsp_token: str | None = None
    background_worker: bool = False  # run the notification and SLA jobs inside this process
    worker_interval_seconds: int = Field(default=60, ge=5, le=3600)


@lru_cache
def get_settings() -> Settings:
    return Settings()
