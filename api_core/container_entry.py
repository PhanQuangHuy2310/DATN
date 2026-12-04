"""Container entrypoint for EAS API / Mock services (Docker Compose & Render).

Features:
- Binds Gunicorn to 0.0.0.0:${PORT:-8000} so Render dynamic ports work seamlessly
  while local Docker Compose continues using port 8000.
- Warms the Redis read cache asynchronously for the API service.
- Optionally runs ``manage.py run_outbox_worker`` in a supervised child process
  using ``EAS_WORKER_DATABASE_URL`` (preserving least-privilege DB role isolation)
  when ``EAS_RUN_EMBEDDED_WORKER=true`` (useful on Render Free tier where
  standalone Background Workers require a paid plan).
"""
from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import time


def _run_embedded_worker(port: str, stop_event: threading.Event) -> None:
    worker_dsn = (os.getenv("EAS_WORKER_DATABASE_URL") or "").strip()
    if not worker_dsn:
        sys.stderr.write(
            "[EAS Entrypoint] EAS_RUN_EMBEDDED_WORKER=true skipped: "
            "EAS_WORKER_DATABASE_URL is empty.\n"
        )
        return

    # Delay slightly so Gunicorn binds before the first loopback internal call.
    stop_event.wait(3.0)
    while not stop_event.is_set():
        worker_env = os.environ.copy()
        worker_env["DATABASE_URL"] = worker_dsn
        worker_env["EAS_SERVICE"] = "api"
        worker_env["EAS_API_INTERNAL_URL"] = f"http://127.0.0.1:{port}"
        proc = subprocess.Popen(
            [sys.executable, "manage.py", "run_outbox_worker"],
            env=worker_env,
        )
        while proc.poll() is None and not stop_event.is_set():
            time.sleep(0.5)
        if stop_event.is_set() and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
            return
        if not stop_event.is_set():
            sys.stderr.write(
                f"[EAS Entrypoint] Embedded outbox worker exited (rc={proc.returncode}); "
                "restarting in 5s.\n"
            )
            stop_event.wait(5.0)


def main() -> int:
    port = (os.getenv("PORT") or "8000").strip()
    workers = (os.getenv("GUNICORN_WORKERS") or "2").strip()
    threads = (os.getenv("GUNICORN_THREADS") or "8").strip()
    timeout = (os.getenv("GUNICORN_TIMEOUT") or "45").strip()
    service = (os.getenv("EAS_SERVICE") or "api").strip().lower()
    embedded_worker = (
        service != "mock"
        and os.getenv("EAS_RUN_EMBEDDED_WORKER", "false").strip().lower() == "true"
    )

    if service != "mock":
        subprocess.Popen(
            [sys.executable, "manage.py", "warm_read_cache"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    gunicorn_cmd = [
        "gunicorn",
        "api_core.config.wsgi:application",
        "--bind",
        f"0.0.0.0:{port}",
        "--workers",
        workers,
        "--threads",
        threads,
        "--timeout",
        timeout,
        "--access-logfile",
        "-",
        "--error-logfile",
        "-",
    ]

    if not embedded_worker:
        os.execvp(gunicorn_cmd[0], gunicorn_cmd)
        return 0

    stop_event = threading.Event()
    worker_thread = threading.Thread(
        target=_run_embedded_worker, args=(port, stop_event), daemon=True
    )
    worker_thread.start()

    web_proc = subprocess.Popen(gunicorn_cmd)

    def _handle_signal(signum: int, _frame: object) -> None:
        stop_event.set()
        if web_proc.poll() is None:
            web_proc.send_signal(signum)

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    rc = web_proc.wait()
    stop_event.set()
    worker_thread.join(timeout=12)
    return rc


if __name__ == "__main__":
    raise SystemExit(main())
