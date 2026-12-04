"""Single configuration source for local processes: <repository>/.env.

Process environment wins over file values (Docker/CI secrets take precedence).
Only the API/worker/AI processes load secrets; Vite exposes VITE_* values only.

Automatic DB fallback: when the configured PostgreSQL DSN points to a local
Supabase instance (127.0.0.1 / localhost / host.docker.internal) that is
unreachable, ``load_project_env`` can fall back to Cloud Supabase credentials
supplied via ``*_FALLBACK`` environment variables or ``.env.supabase_cloud.bak``.
"""
from __future__ import annotations

import os
import re
import socket
import sys
from collections.abc import MutableMapping
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
KEY = re.compile(r"^[A-Za-z_][A-Za-z_0-9]*$")
LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1", "host.docker.internal"})
FALLBACK_KEYS = (
    "EAS_API_DATABASE_URL",
    "EAS_WORKER_DATABASE_URL",
    "EAS_MOCK_DATABASE_URL",
    "EAS_SUPABASE_URL",
    "EAS_SUPABASE_SECRET_KEY",
)
ALIASES = {
    "DATABASE_URL": "EAS_API_DATABASE_URL",
    "DJANGO_SECRET_KEY": "EAS_DJANGO_SECRET_KEY",
    "DJANGO_DEBUG": "EAS_DJANGO_DEBUG",
    "DJANGO_ALLOWED_HOSTS": "EAS_DJANGO_ALLOWED_HOSTS",
    "DJANGO_CSRF_TRUSTED_ORIGINS": "EAS_CSRF_TRUSTED_ORIGINS",
    "SUPABASE_URL": "EAS_SUPABASE_URL",
    "SUPABASE_SECRET_KEY": "EAS_SUPABASE_SECRET_KEY",
    "EAS_AI_INTERNAL_SECRET": "INTERNAL_API_SECRET",
    "LOG_LEVEL": "EAS_LOG_LEVEL",
}


def _parse_env_file(env_file: Path) -> dict[str, str]:
    parsed: dict[str, str] = {}
    if not env_file.is_file():
        return parsed
    for line_no, raw in enumerate(env_file.read_text(encoding="utf-8-sig").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        name, sep, value = line.partition("=")
        name, value = name.strip(), value.strip()
        if not sep or not KEY.fullmatch(name):
            raise ValueError(f"Invalid environment file, line {line_no}")
        if value.startswith(("'", '"')):
            if len(value) < 2 or value[-1] != value[0]:
                raise ValueError(f"Invalid quoted value on line {line_no}")
            value = value[1:-1]
        parsed[name] = value
    return parsed


def _extract_pg_host_port(dsn: str) -> tuple[str, int] | None:
    if not dsn or "://" not in dsn:
        return None
    scheme, rest = dsn.split("://", 1)
    if scheme not in {"postgres", "postgresql"} or "@" not in rest:
        return None
    _, endpoint = rest.rsplit("@", 1)
    host_port = endpoint.split("/", 1)[0]
    try:
        if host_port.startswith("["):
            host, sep, port_str = host_port[1:].partition("]:")
            if not sep:
                return None
            return host.lower(), int(port_str)
        if ":" in host_port:
            host, port_str = host_port.rsplit(":", 1)
            return host.lower(), int(port_str)
        return host_port.lower(), 5432
    except ValueError:
        return None


def _tcp_reachable(host: str, port: int, timeout: float = 1.2) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _load_fallback_values(
    env: MutableMapping[str, str], fallback_file: Path | None = None
) -> dict[str, str]:
    values: dict[str, str] = {}
    candidate_file = fallback_file
    if candidate_file is None:
        raw_path = (env.get("EAS_FALLBACK_ENV_FILE") or "").strip()
        candidate_file = Path(raw_path) if raw_path else (ROOT / ".env.supabase_cloud.bak")
    if candidate_file.is_file():
        try:
            file_vals = _parse_env_file(candidate_file)
            for k in FALLBACK_KEYS:
                if file_vals.get(k):
                    values[k] = file_vals[k]
        except ValueError:
            pass
    # Explicit *_FALLBACK env vars take priority over fallback file.
    for k in FALLBACK_KEYS:
        explicit = (env.get(f"{k}_FALLBACK") or "").strip()
        if explicit:
            values[k] = explicit
    return values


def apply_cloud_fallback_if_needed(
    env: MutableMapping[str, str], fallback_file: Path | None = None
) -> bool:
    """Switch local Supabase DSNs to Cloud Supabase when local DB is unreachable."""
    if (
        (env.get("EAS_ENV") or "").strip().lower() == "test"
        or env.get("EAS_SKIP_DOTENV") == "1"
        or env.get("EAS_DISABLE_DB_FALLBACK") == "1"
    ):
        return False

    service = (env.get("EAS_SERVICE") or "api").strip().lower()
    if service == "mock":
        primary_dsn = (env.get("EAS_MOCK_DATABASE_URL") or env.get("DATABASE_URL") or "").strip()
    else:
        primary_dsn = (
            env.get("DATABASE_URL")
            or env.get("EAS_API_DATABASE_URL")
            or env.get("EAS_WORKER_DATABASE_URL")
            or ""
        ).strip()

    host_port = _extract_pg_host_port(primary_dsn)
    if not host_port:
        return False
    host, port = host_port
    if host not in LOCAL_HOSTS:
        return False

    probe_host = host
    if env.get("EAS_IN_DOCKER") == "1" and host in {"127.0.0.1", "localhost"}:
        probe_host = (env.get("EAS_DOCKER_HOST_ALIAS") or "host.docker.internal").strip()

    timeout_s = float(env.get("EAS_DB_FALLBACK_PROBE_TIMEOUT", "1.2"))
    if _tcp_reachable(probe_host, port, timeout=timeout_s):
        env.setdefault("EAS_ACTIVE_DB_SOURCE", "local")
        return False

    fallback = _load_fallback_values(env, fallback_file=fallback_file)
    if service == "mock":
        target_role_key = "EAS_MOCK_DATABASE_URL"
    elif (
        env.get("DATABASE_URL")
        and env.get("EAS_WORKER_DATABASE_URL")
        and env.get("DATABASE_URL") == env.get("EAS_WORKER_DATABASE_URL")
    ):
        target_role_key = "EAS_WORKER_DATABASE_URL"
    else:
        target_role_key = "EAS_API_DATABASE_URL"

    target_dsn = fallback.get(target_role_key, "")
    target_hp = _extract_pg_host_port(target_dsn)
    if not target_hp or target_hp[0] in LOCAL_HOSTS:
        return False

    for k in FALLBACK_KEYS:
        if fallback.get(k):
            env[k] = fallback[k]
    env["DATABASE_URL"] = target_dsn
    if fallback.get("EAS_SUPABASE_URL"):
        env["SUPABASE_URL"] = fallback["EAS_SUPABASE_URL"]
    if fallback.get("EAS_SUPABASE_SECRET_KEY"):
        env["SUPABASE_SECRET_KEY"] = fallback["EAS_SUPABASE_SECRET_KEY"]
    env["EAS_ACTIVE_DB_SOURCE"] = "cloud_fallback"

    sb_host = urlsplit(env.get("SUPABASE_URL", "")).hostname or target_hp[0]
    sys.stderr.write(
        f"[EAS DB Fallback] Local PostgreSQL ({probe_host}:{port}) unreachable; "
        f"switched to Cloud Supabase ({target_hp[0]}:{target_hp[1]}, storage={sb_host}).\n"
    )
    return True


def load_project_env(path: Path | None = None) -> None:
    env_file = path or (ROOT / ".env")
    # EAS_SKIP_DOTENV=1 isolates a process from the local .env (tests, CI probes).
    if env_file.is_file() and os.environ.get("EAS_SKIP_DOTENV") != "1":
        for name, value in _parse_env_file(env_file).items():
            os.environ.setdefault(name, value)
    for destination, source in ALIASES.items():
        if os.environ.get(source):
            os.environ.setdefault(destination, os.environ[source])
    apply_cloud_fallback_if_needed(os.environ)
