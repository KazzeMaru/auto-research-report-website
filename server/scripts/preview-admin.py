"""Explicit loopback-only development preview; never used by the production runner."""

import argparse
import asyncio
import json
import os
import sys
import tempfile
from dataclasses import replace
from pathlib import Path

repo = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(repo / "server/src"), str(repo / "server/tests")]

import phase2c_http_fixture as fixture  # noqa: E402

from research_workbench.auth.local_admin import manage_local_admin  # noqa: E402


async def run(web, ready_out):
    root = Path(tempfile.mkdtemp(prefix="workbench-admin-preview-"))
    original = fixture.create_app

    def local_app(**kwargs):
        kwargs["config"] = replace(kwargs["config"], web_dir=web)
        app = original(**kwargs)
        manage_local_admin(
            root,
            "preview-admin",
            password_out=root / "admin-password.txt",
            daily_limit=50,
            active_limit=8,
        )
        return app

    fixture.create_app = local_app
    task = asyncio.create_task(fixture.serve(root, 4))
    while not (root / "ready.json").exists():
        if task.done():
            await task
        await asyncio.sleep(0.1)
    ready = json.loads((root / "ready.json").read_text())
    ready.update(
        adminUsername="preview-admin",
        adminPasswordFile=str(root / "admin-password.txt"),
        dataDir=str(root),
        syntheticData=True,
        modelMode="deterministic-fixture",
    )
    ready_out.write_text(json.dumps(ready), encoding="utf-8")
    print(
        f"Preview: {ready['origin']}/#/login\nAdministrator: preview-admin\nPassword file: {root / 'admin-password.txt'}",
        flush=True,
    )
    await task


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-dir", required=True, type=Path)
    parser.add_argument("--ready-out", required=True, type=Path)
    args = parser.parse_args()
    if os.name != "posix":
        parser.error("Use Linux or WSL with the website server[dev] environment.")
    if not (args.web_dir / "workbench-release.json").is_file():
        parser.error("--web-dir requires a sealed same-origin workbench build.")
    asyncio.run(run(args.web_dir.resolve(), args.ready_out.resolve()))
