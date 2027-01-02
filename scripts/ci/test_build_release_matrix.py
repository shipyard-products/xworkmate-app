#!/usr/bin/env python3
"""Unit tests for scripts/ci/build_release_matrix.py."""

from __future__ import annotations

import importlib.util
from pathlib import Path
import tempfile
import unittest

MODULE_PATH = Path(__file__).with_name("build_release_matrix.py")
SPEC = importlib.util.spec_from_file_location("build_release_matrix", MODULE_PATH)
assert SPEC is not None and SPEC.loader is not None
brm = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(brm)


class BuildReleaseMatrixTest(unittest.TestCase):
    def test_detect_platform_cloud_web_takes_precedence_over_linux(self) -> None:
        self.assertEqual(
            brm.detect_platform("xworkmate-cloud-web-1.2.8-linux-amd64.tar.gz"),
            "cloud-web",
        )

    def test_detect_platform_unsigned_ios_app_zip(self) -> None:
        self.assertEqual(brm.detect_platform("XWorkmate.app.zip"), "ios")
        self.assertEqual(brm.detect_platform("xworkmate-1.2.8.app.zip"), "ios")

    def test_detect_platform_standard_artifacts(self) -> None:
        cases = {
            "XWorkmate-1.2.8-arm64.dmg": "macos",
            "XWorkmate-1.2.8-x86_64.dmg": "macos",
            "xworkmate-1.2.8-amd64.msi": "windows",
            "xworkmate-windows-1.2.8-amd64.zip": "windows",
            "xworkmate_1.2.8-1_amd64.deb": "linux",
            "xworkmate-1.2.8-1.x86_64.rpm": "linux",
            "XWorkmate-1.2.8.ipa": "ios",
            "xworkmate-1.2.8-arm64.apk": "android",
            "xworkmate-1.2.8.aab": "android",
        }
        for filename, expected in cases.items():
            with self.subTest(filename=filename):
                self.assertEqual(brm.detect_platform(filename), expected)

    def test_detect_audience_and_primary_formats(self) -> None:
        self.assertEqual(brm.detect_audience("zip", "XWorkmate.app.zip"), "internal")
        self.assertFalse(brm.is_primary_package("ios", "zip"))
        self.assertEqual(
            brm.detect_audience("zip", "xworkmate-windows-1.2.8-amd64.zip"),
            "end_user",
        )
        self.assertTrue(brm.is_primary_package("windows", "zip"))
        self.assertEqual(
            brm.detect_audience("tar.gz", "xworkmate-cloud-web-1.2.8-linux-amd64.tar.gz"),
            "end_user",
        )
        self.assertTrue(brm.is_primary_package("cloud-web", "tar.gz"))
        self.assertEqual(brm.detect_audience("ipa", "XWorkmate.ipa"), "sideload")
        self.assertEqual(brm.detect_audience("pkg", "XWorkmate.pkg"), "store_only")

    def test_build_matrix_classifies_cloud_web_ios_app_zip_and_versioned_windows_zip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            artifacts = [
                "xworkmate-cloud-web-1.2.8-linux-amd64.tar.gz",
                "xworkmate-windows-1.2.8-amd64.zip",
                "xworkmate-1.2.8-amd64.msi",
                "XWorkmate.app.zip",
                "xworkmate_1.2.8-1_amd64.deb",
            ]
            for name in artifacts:
                (dist / name).write_bytes(b"test-payload")

            _matrix, entry = brm.build_matrix(
                "xworkmate",
                "v1.2.8",
                "stable",
                dist,
                repo="shipyard-products/xworkmate-app",
                commit_sha="abcdef123456",
            )
            by_id = {p["id"]: p for p in entry["platforms"]}

            self.assertIn("cloud-web", by_id)
            self.assertEqual(by_id["cloud-web"]["label"], "Cloud-Web")
            self.assertEqual(by_id["cloud-web"]["labelZh"], "云端部署 (Cloud-Web)")
            cw_pkg = by_id["cloud-web"]["packages"][0]
            self.assertEqual(cw_pkg["format"], "tar.gz")
            self.assertEqual(cw_pkg["arch"], "amd64")
            self.assertTrue(cw_pkg["primary"])
            self.assertEqual(cw_pkg["audience"], "end_user")

            self.assertIn("ios", by_id)
            ios_pkg = by_id["ios"]["packages"][0]
            self.assertEqual(ios_pkg["name"], "XWorkmate.app.zip")
            self.assertEqual(ios_pkg["audience"], "internal")
            self.assertFalse(ios_pkg["primary"])

            self.assertIn("windows", by_id)
            win_names = {p["name"] for p in by_id["windows"]["packages"]}
            self.assertEqual(
                win_names,
                {"xworkmate-windows-1.2.8-amd64.zip", "xworkmate-1.2.8-amd64.msi"},
            )

            self.assertIn("linux", by_id)
            linux_names = {p["name"] for p in by_id["linux"]["packages"]}
            self.assertEqual(linux_names, {"xworkmate_1.2.8-1_amd64.deb"})

    def test_build_matrix_preserves_existing_mobile_platforms_for_desktop_only_release(self) -> None:
        existing_matrix = {
            "schemaVersion": 1,
            "product": "xworkmate",
            "defaultChannel": "stable",
            "channels": {
                "stable": {
                    "tag": "v1.2.10",
                    "version": "1.2.10",
                    "channel": "stable",
                    "platforms": [
                        {
                            "id": "macos",
                            "label": "macOS",
                            "labelZh": "macOS",
                            "supportStatus": "supported",
                            "packages": [{"name": "XWorkmate-1.2.10-arm64.dmg"}],
                        },
                        {
                            "id": "ios",
                            "label": "iOS",
                            "labelZh": "iOS",
                            "supportStatus": "supported",
                            "packages": [
                                {
                                    "name": "XWorkmate-1.2.10.ipa",
                                    "format": "ipa",
                                    "primary": True,
                                    "audience": "sideload",
                                }
                            ],
                        },
                        {
                            "id": "android",
                            "label": "Android",
                            "labelZh": "Android",
                            "supportStatus": "supported",
                            "packages": [
                                {
                                    "name": "xworkmate-1.2.10-arm64.apk",
                                    "format": "apk",
                                    "primary": True,
                                    "audience": "end_user",
                                }
                            ],
                        },
                    ],
                },
                "latest": {
                    "tag": "v1.2.11-rc1",
                    "version": "1.2.11-rc1",
                    "channel": "latest",
                    "platforms": [
                        {
                            "id": "ios",
                            "label": "iOS",
                            "labelZh": "iOS",
                            "supportStatus": "supported",
                            "packages": [
                                {
                                    "name": "XWorkmate-1.2.11-rc1.ipa",
                                    "format": "ipa",
                                    "primary": True,
                                    "audience": "sideload",
                                }
                            ],
                        },
                    ],
                },
            },
            "history": [],
        }

        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            for name in (
                "XWorkmate-1.2.12-arm64.dmg",
                "xworkmate-1.2.12-amd64.msi",
                "xworkmate_1.2.12-1_amd64.deb",
                "xworkmate-cloud-web-1.2.12-linux-amd64.tar.gz",
            ):
                (dist / name).write_bytes(b"desktop-payload")

            matrix, entry = brm.build_matrix(
                "xworkmate",
                "v1.2.12",
                "stable",
                dist,
                repo="shipyard-products/xworkmate-app",
                commit_sha="1234567890ab",
                existing_matrix=existing_matrix,
            )

            stable_by_id = {p["id"]: p for p in entry["platforms"]}
            self.assertEqual(
                set(stable_by_id.keys()),
                {"android", "cloud-web", "ios", "linux", "macos", "windows"},
            )
            self.assertEqual(
                stable_by_id["macos"]["packages"][0]["name"],
                "XWorkmate-1.2.12-arm64.dmg",
            )
            self.assertEqual(
                stable_by_id["ios"]["packages"][0]["name"],
                "XWorkmate-1.2.10.ipa",
            )
            self.assertEqual(
                stable_by_id["android"]["packages"][0]["name"],
                "xworkmate-1.2.10-arm64.apk",
            )

            latest_by_id = {
                p["id"]: p for p in matrix["channels"]["latest"]["platforms"]
            }
            # latest channel preserves its own ios entry and falls back to stable for android
            self.assertEqual(
                latest_by_id["ios"]["packages"][0]["name"],
                "XWorkmate-1.2.11-rc1.ipa",
            )
            self.assertEqual(
                latest_by_id["android"]["packages"][0]["name"],
                "xworkmate-1.2.10-arm64.apk",
            )
            self.assertEqual(
                latest_by_id["macos"]["packages"][0]["name"],
                "XWorkmate-1.2.12-arm64.dmg",
            )


if __name__ == "__main__":
    unittest.main()
