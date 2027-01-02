#!/usr/bin/env python3
"""Build release-matrix.json and release-manifest.json for dual-mirror sync (dl.svc.plus + cn-dl.svc.plus)."""

from __future__ import annotations

import argparse
import copy
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from typing import Any

PLATFORM_LABELS: dict[str, tuple[str, str]] = {
    "macos": ("macOS", "macOS"),
    "windows": ("Windows", "Windows"),
    "linux": ("Linux", "Linux"),
    "ios": ("iOS", "iOS"),
    "android": ("Android", "Android"),
    "cloud-web": ("Cloud-Web", "云端部署 (Cloud-Web)"),
}

PRIMARY_FORMATS: dict[str, set[str]] = {
    "macos": {"dmg"},
    "windows": {"msi", "zip"},
    "linux": {"deb", "rpm"},
    "android": {"apk"},
    "ios": {"ipa"},
    "cloud-web": {"tar.gz"},
}

IGNORED_FILES = {"release-matrix.json", "release-manifest.json"}

# Mobile platforms are built and released by shipyard-products/Xworkmate-mobile.
# When xworkmate-app publishes desktop + cloud-web releases, preserve any
# existing ios/android platform entries from the live release-matrix.json so
# mobile download links are not wiped out.
PRESERVED_EXTERNAL_PLATFORMS: tuple[str, ...] = ("ios", "android")


def detect_platform(filename: str) -> str:
    low = filename.lower()
    if "cloud-web" in low:
        return "cloud-web"
    if "macos" in low or "darwin" in low or low.endswith(".dmg") or low.endswith(".pkg"):
        return "macos"
    if "windows" in low or low.endswith(".exe") or low.endswith(".msi") or low.endswith(".msix"):
        return "windows"
    if "android" in low or low.endswith(".apk") or low.endswith(".aab"):
        return "android"
    if "ios" in low or low.endswith(".ipa") or low.endswith(".app.zip"):
        return "ios"
    return "linux"


def detect_arch(filename: str) -> str:
    low = filename.lower()
    if "arm64" in low or "aarch64" in low:
        return "arm64"
    if "amd64" in low or "x86_64" in low or "x64" in low:
        return "amd64"
    return "universal"


def detect_format(filename: str) -> str:
    low = filename.lower()
    for ext in (".tar.gz", ".dmg", ".pkg", ".deb", ".rpm", ".msi", ".msix", ".exe", ".zip", ".apk", ".aab", ".ipa", ".appimage"):
        if low.endswith(ext):
            return ext.lstrip(".")
    return "binary"


def detect_audience(fmt: str, filename: str = "") -> str:
    if filename.lower().endswith(".app.zip"):
        return "internal"
    if fmt == "ipa":
        return "sideload"
    if fmt in {"pkg", "aab", "msix"}:
        return "store_only"
    return "end_user"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def is_primary_package(platform: str, fmt: str) -> bool:
    return fmt in PRIMARY_FORMATS.get(platform, set())


def _merge_preserved_platforms(
    platforms: list[dict[str, Any]],
    existing_matrix: dict[str, Any] | None,
    product: str,
    channel: str,
) -> list[dict[str, Any]]:
    """Preserve ios/android platform entries from existing_matrix when absent in this build."""
    if not (isinstance(existing_matrix, dict) and existing_matrix.get("product") == product):
        return platforms
    old_channels = existing_matrix.get("channels")
    if not isinstance(old_channels, dict):
        return platforms

    present_ids = {p["id"] for p in platforms if isinstance(p.get("id"), str)}
    fallback_channel = "latest" if channel == "stable" else "stable"
    merged = [copy.deepcopy(p) for p in platforms]

    for pid in PRESERVED_EXTERNAL_PLATFORMS:
        if pid in present_ids:
            continue
        for candidate_channel in (channel, fallback_channel):
            ch_entry = old_channels.get(candidate_channel)
            if not isinstance(ch_entry, dict):
                continue
            ch_platforms = ch_entry.get("platforms")
            if not isinstance(ch_platforms, list):
                continue
            match = next(
                (
                    item
                    for item in ch_platforms
                    if isinstance(item, dict)
                    and item.get("id") == pid
                    and isinstance(item.get("packages"), list)
                    and len(item["packages"]) > 0
                ),
                None,
            )
            if match is not None:
                merged.append(copy.deepcopy(match))
                present_ids.add(pid)
                break

    merged.sort(key=lambda item: str(item.get("id", "")))
    return merged


def build_matrix(
    product: str,
    tag: str,
    channel: str,
    dist_dir: Path,
    *,
    repo: str = "",
    commit_sha: str = "",
    workflow_run_url: str = "",
    global_synced: bool = True,
    cn_synced: bool = True,
    existing_matrix: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    version = tag.lstrip("v")
    by_platform: dict[str, list[dict[str, Any]]] = {}
    for file_path in sorted(dist_dir.iterdir()):
        if not file_path.is_file():
            continue
        name = file_path.name
        if name.startswith("SHA256SUMS") or name in IGNORED_FILES:
            continue
        platform = detect_platform(name)
        fmt = detect_format(name)
        rel_path = f"/releases/{product}/{tag}/{name}"
        pkg: dict[str, Any] = {
            "name": name,
            "arch": detect_arch(name),
            "format": fmt,
            "path": rel_path,
            "size": file_path.stat().st_size,
            "sha256": sha256_file(file_path),
            "primary": is_primary_package(platform, fmt),
            "audience": detect_audience(fmt, name),
            "url": f"https://dl.svc.plus{rel_path}",
            "cnUrl": f"https://cn-dl.svc.plus{rel_path}",
            "latestUrl": f"https://dl.svc.plus/releases/{product}/latest/{name}",
            "cnLatestUrl": f"https://cn-dl.svc.plus/releases/{product}/latest/{name}",
        }
        if repo:
            pkg["githubUrl"] = f"https://github.com/{repo}/releases/download/{tag}/{name}"
        by_platform.setdefault(platform, []).append(pkg)

    base_platforms = []
    for pid, pkgs in sorted(by_platform.items()):
        label, label_zh = PLATFORM_LABELS.get(pid, (pid, pid))
        base_platforms.append({
            "id": pid,
            "label": label,
            "labelZh": label_zh,
            "supportStatus": "supported",
            "packages": pkgs,
        })

    platforms = _merge_preserved_platforms(base_platforms, existing_matrix, product, channel)

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest_path = f"/releases/{product}/{tag}/release-manifest.json"
    entry: dict[str, Any] = {
        "tag": tag,
        "version": version,
        "channel": channel,
        "publishedAt": now,
        "mirrors": {
            "global": {"synced": global_synced},
            "cn": {"synced": cn_synced},
        },
        "platforms": platforms,
        "manifestPath": manifest_path,
    }
    if commit_sha:
        entry["commitSha"] = commit_sha[:7]
    if repo:
        entry["releaseUrl"] = f"https://github.com/{repo}/releases/tag/{tag}"
    if workflow_run_url:
        entry["workflowRunUrl"] = workflow_run_url

    channels: dict[str, Any] = {"stable": None, "latest": None}
    history: list[dict[str, Any]] = []
    if isinstance(existing_matrix, dict) and existing_matrix.get("product") == product:
        old_channels = existing_matrix.get("channels")
        if isinstance(old_channels, dict):
            channels["stable"] = old_channels.get("stable")
            channels["latest"] = old_channels.get("latest")
        old_history = existing_matrix.get("history")
        if isinstance(old_history, list):
            for item in old_history:
                if (
                    isinstance(item, dict)
                    and isinstance(item.get("tag"), str)
                    and isinstance(item.get("matrixPath"), str)
                    and item.get("tag") != tag
                ):
                    history.append(item)

    if channel == "stable":
        channels["stable"] = entry
        latest_entry = dict(entry)
        latest_entry["channel"] = "latest"
        latest_entry["platforms"] = _merge_preserved_platforms(
            base_platforms, existing_matrix, product, "latest"
        )
        channels["latest"] = latest_entry
        default_channel = "stable"
    else:
        channels["latest"] = entry
        default_channel = "stable" if channels.get("stable") else "latest"

    history_item: dict[str, Any] = {
        "tag": tag,
        "version": version,
        "channel": channel,
        "publishedAt": now,
        "matrixPath": manifest_path,
    }
    history = [history_item] + history[:29]

    matrix: dict[str, Any] = {
        "schemaVersion": 1,
        "product": product,
        "generatedAt": now,
        "defaultChannel": default_channel,
        "channels": channels,
        "history": history,
    }
    return matrix, entry


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--product", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--channel", default="latest")
    parser.add_argument("--dist-dir", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--manifest-output", default="")
    parser.add_argument("--existing-matrix", default="")
    parser.add_argument("--repo", default="")
    parser.add_argument("--commit-sha", default="")
    parser.add_argument("--workflow-run-url", default="")
    parser.add_argument("--global-synced", default="true")
    parser.add_argument("--cn-synced", default="true")
    args = parser.parse_args()

    existing: dict[str, Any] | None = None
    if args.existing_matrix:
        existing_path = Path(args.existing_matrix)
        if existing_path.is_file():
            try:
                existing = json.loads(existing_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                existing = None

    global_synced = args.global_synced.lower() not in {"0", "false", "no"}
    cn_synced = args.cn_synced.lower() not in {"0", "false", "no"}

    matrix, entry = build_matrix(
        args.product,
        args.tag,
        args.channel,
        Path(args.dist_dir),
        repo=args.repo,
        commit_sha=args.commit_sha,
        workflow_run_url=args.workflow_run_url,
        global_synced=global_synced,
        cn_synced=cn_synced,
        existing_matrix=existing,
    )
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(matrix, indent=2) + "\n", encoding="utf-8")

    if args.manifest_output:
        mout = Path(args.manifest_output)
        mout.parent.mkdir(parents=True, exist_ok=True)
        mout.write_text(json.dumps(entry, indent=2) + "\n", encoding="utf-8")

    pkg_count = sum(len(p["packages"]) for p in entry["platforms"])
    print(f"Wrote {out} ({pkg_count} packages, channel={args.channel}, default={matrix['defaultChannel']})")


if __name__ == "__main__":
    main()
