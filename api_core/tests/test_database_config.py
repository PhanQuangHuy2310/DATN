"""Connection URLs read from the environment: PostgreSQL and Redis."""

from pathlib import Path

from django.test import SimpleTestCase

from api_core.config.database import (
    DatabaseUrlError,
    parse_database_url,
    resolve_redis_url,
)


class DatabaseUrlTests(SimpleTestCase):
    def test_parses_encoded_postgres_url(self):
        config = parse_database_url(
            "postgresql://eas_api:p%40ss@db.example.com:5432/postgres?sslmode=verify-full"
        )
        self.assertEqual(config["USER"], "eas_api")
        self.assertEqual(config["PASSWORD"], "p@ss")
        self.assertEqual(config["HOST"], "db.example.com")
        self.assertEqual(config["OPTIONS"]["sslmode"], "verify-full")

    def test_supports_legacy_unescaped_at_without_logging_it(self):
        config = parse_database_url(
            "postgresql://user:p@ss@db.example.com:5432/postgres"
        )
        self.assertEqual(config["PASSWORD"], "p@ss")
        self.assertEqual(config["HOST"], "db.example.com")

    def test_rejects_non_postgres_url(self):
        with self.assertRaises(DatabaseUrlError):
            parse_database_url("sqlite:///tmp/db.sqlite3")


class RedisUrlTests(SimpleTestCase):
    """Item 5.3: Redis port comes from the environment (6380 outside Docker)."""

    def test_explicit_url_wins(self):
        env = {"REDIS_URL": " redis://redis:6379/0 ", "EAS_REDIS_PORT": "7000"}
        self.assertEqual(resolve_redis_url(env), "redis://redis:6379/0")

    def test_port_defaults_to_6380_outside_docker(self):
        self.assertEqual(
            resolve_redis_url({"EAS_REDIS_HOST": "127.0.0.1"}),
            "redis://127.0.0.1:6380/0",
        )
        self.assertEqual(
            resolve_redis_url({"EAS_REDIS_PORT": "6390"}), "redis://127.0.0.1:6390/0"
        )

    def test_no_redis_configured(self):
        self.assertEqual(resolve_redis_url({}), "")

    def test_invalid_port_rejected(self):
        with self.assertRaises(RuntimeError):
            resolve_redis_url({"EAS_REDIS_PORT": "70000"})

    def test_compose_publishes_redis_on_6380(self):
        compose = (
            Path(__file__).resolve().parents[2] / "docker-compose.yml"
        ).read_text(encoding="utf-8")
        self.assertIn('"127.0.0.1:${EAS_REDIS_HOST_PORT:-6380}:6379"', compose)


class CloudSupabaseFallbackTests(SimpleTestCase):
    def test_switches_to_cloud_when_local_unreachable(self):
        from unittest.mock import patch

        from project_env import apply_cloud_fallback_if_needed

        env = {
            "EAS_ENV": "development",
            "DATABASE_URL": "postgresql://eas_backend_login:local@127.0.0.1:55322/postgres?sslmode=disable",
            "EAS_API_DATABASE_URL": "postgresql://eas_backend_login:local@127.0.0.1:55322/postgres?sslmode=disable",
            "EAS_API_DATABASE_URL_FALLBACK": "postgresql://eas_backend_login.ref:cloud@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
            "EAS_SUPABASE_URL": "http://127.0.0.1:55321",
            "EAS_SUPABASE_URL_FALLBACK": "https://ref.supabase.co",
        }
        with patch("project_env._tcp_reachable", return_value=False):
            switched = apply_cloud_fallback_if_needed(env, fallback_file=Path("/nonexistent"))
        self.assertTrue(switched)
        self.assertEqual(env["DATABASE_URL"], env["EAS_API_DATABASE_URL_FALLBACK"])
        self.assertEqual(env["SUPABASE_URL"], "https://ref.supabase.co")
        self.assertEqual(env["EAS_ACTIVE_DB_SOURCE"], "cloud_fallback")

    def test_preserves_worker_role_on_fallback(self):
        from unittest.mock import patch

        from project_env import apply_cloud_fallback_if_needed

        worker_local = "postgresql://eas_worker_login:local@127.0.0.1:55322/postgres?sslmode=disable"
        worker_cloud = "postgresql://eas_worker_login.ref:cloud@aws-0.pooler.supabase.com:6543/postgres?sslmode=require"
        env = {
            "EAS_ENV": "development",
            "DATABASE_URL": worker_local,
            "EAS_WORKER_DATABASE_URL": worker_local,
            "EAS_WORKER_DATABASE_URL_FALLBACK": worker_cloud,
            "EAS_API_DATABASE_URL_FALLBACK": "postgresql://eas_backend_login.ref:cloud@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
        }
        with patch("project_env._tcp_reachable", return_value=False):
            switched = apply_cloud_fallback_if_needed(env, fallback_file=Path("/nonexistent"))
        self.assertTrue(switched)
        self.assertEqual(env["DATABASE_URL"], worker_cloud)

    def test_skips_fallback_when_local_reachable_or_cloud_primary(self):
        from unittest.mock import patch

        from project_env import apply_cloud_fallback_if_needed

        local_env = {
            "EAS_ENV": "development",
            "DATABASE_URL": "postgresql://eas_backend_login:local@127.0.0.1:55322/postgres?sslmode=disable",
            "EAS_API_DATABASE_URL_FALLBACK": "postgresql://eas_backend_login.ref:cloud@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
        }
        with patch("project_env._tcp_reachable", return_value=True):
            self.assertFalse(apply_cloud_fallback_if_needed(local_env, fallback_file=Path("/nonexistent")))
        self.assertEqual(local_env["EAS_ACTIVE_DB_SOURCE"], "local")

        cloud_env = {
            "EAS_ENV": "production",
            "DATABASE_URL": "postgresql://eas_backend_login.ref:cloud@aws-0.pooler.supabase.com:6543/postgres?sslmode=require",
        }
        with patch("project_env._tcp_reachable") as probe:
            self.assertFalse(apply_cloud_fallback_if_needed(cloud_env, fallback_file=Path("/nonexistent")))
            probe.assert_not_called()
